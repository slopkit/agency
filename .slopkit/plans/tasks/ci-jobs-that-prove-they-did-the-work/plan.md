---
title: CI jobs that prove they did the work, not just that they exited
status: "status::draft"
kind: task
spec: steward-gated-ci-guards
source_mr_iid: 69
split_from_mr_iid: 69
mr_iid: 80
---
Spec: `.slopkit/specs/steward-gated-ci-guards/SPEC.md` (spec MR !69), items 1–3. Delivery shape: single task, no epic, no milestone.

**Outcome:** three CI checks that stand between an agent's work and the live forge can no longer end a pipeline green having done nothing. A deploy's required refs are proven present by a named red job during the *same* run, a cleanup that fails every deletion exits non-zero, and the steward job goes red when its session wrote no page for today.

**Files:** `.gitlab-ci.yml`, `scripts/assert-required-env.ts` (new), `scripts/assert-required-env.test.ts` (new), `scripts/remove-archived-projects.ts` + test, `scripts/cleanup-projects.ts` + test, `deploy.nix` (header comment only), `templates/gitlab-ci/agentic.yml` (`kit:refresh-webhooks` retry block), `AGENTS.md` § Package CI.

**This file supersedes the questions the spec left open** (SPEC "Open questions for the human" 1–3). The decisions, with reasons, are in §0. If you disagree with any of them, say which and the plan changes before Developer starts.

## 0. Resolved decisions

| Spec question | Decision | Why |
|---|---|---|
| 1. Which role PATs does the guard assert? | Only `KIT_TOKEN_OPERATOR` and `KIT_TOKEN_STEWARD`, plus the five non-role refs. Seven `KIT_TOKEN_<ROLE>` refs stay out. | A guard that fails on a ref nothing reads reds the nightly for no reason. Each role's `--require` is added when its token consumer lands. |
| 2. Where does the guard run? | Both: job `kit:assert-secrets` in stage `maintenance` (named red job, `needs: []`), **and** the same script at the head of `deploy`'s script (the `.push:deploy` component). `deploy_review` gets **no** guard. | GitLab 17 only allows `needs` on jobs in stages *before* the target, so `maintenance` (last stage) can never gate `deploy`. The guard job alone would also fire one run late for a default-branch push. Putting the call inside `deploy` makes it a real gate for the run that is about to ship. `deploy_review` uses review credentials from the Push component, not the production refs, so a guard there would red docs/preview MRs for a missing production secret. |
| 3. Is the steward page check only a snapshot? | Yes, snapshot only. Yesterday's path is not checked — that is a separate item. | Keeps this task one job, two exit paths, one comment. |
| Secret values | No secret value moves, no `deploy.nix` value changes; the header comment is prose only. | Same as the spec. |

The question-2 answer is a deliberate departure from the spec's "guard job with a `needs` edge on `deploy`": that edge is not expressible in this stage list (`sync, test, publish, deploy, integration, maintenance`). Nothing here weakens the acceptance criterion — `deploy` still cannot ship past a failed guard, and the failure is now early in the same pipeline instead of a manifest error two stages later.

## 1. `kit:assert-secrets` — refs proven present before the deploy

### `scripts/assert-required-env.ts` (new)

- Header comment with the invocation, matching the other `scripts/*.ts` files (CJS-free top-level `main()` + `.catch`).
- Parse `--require NAME` (repeatable) and `--require=NAME`. Anything else is a usage error. No `--require` at all is a usage error. Both print usage to stderr and `process.exit(2)`, so "the guard is misconfigured" is distinguishable from "a ref is missing" (`1`).
- Absent means `undefined` **or** empty string — an unset CI variable reaches the job as an empty string, and `deploy.nix`'s `or ""` would otherwise look satisfied.
- Validate the name shape (`/^[A-Z][A-Z0-9_]*$/`) before touching `process.env`, so a typo in the job's flag list is also a usage error. Do not read `process.env` by computed name for anything that did not pass that check.
- Output, exactly: one `MISSING <NAME>` line per absent ref, sorted, then a closing line `missing=<n> required=<n>`. Never print a value, a length, or a prefix of a value.
- `process.exitCode = 1` when `missing > 0`; a clean run prints `ok required=<n>`.
- Requirements for this job, at implementation time read back from the file rather than copied by hand: the seven names in §0, table row 1. Every one of them must appear as `variables.<NAME>` or in the job-level `GITLAB_TOKEN: $RELAY_GITLAB_TOKEN` mapping of `deploy`. If a name in the list is not read by `deploy` or by a scheduled job, drop it.

### `.gitlab-ci.yml`

- New `kit:assert-secrets`, `extends: .test_node`, `stage: maintenance`, `needs: []`, same `nix`/`k8s` tags as its neighbours.
- `variables:` mirroring the deploy's job-level mapping — `GITLAB_TOKEN: $RELAY_GITLAB_TOKEN`, `RIG_RUNTIME_TOKEN: $RIG_RUNTIME_TOKEN`, `KIT_WEBHOOK_TOKEN`, `FLUE_DATABASE_URL`, `KIT_TOKEN_OPERATOR`, `KIT_TOKEN_STEWARD`. The point is to assert availability *to deploy*, so the job must receive what deploy receives, by the same names.
- `script:` one `node --experimental-strip-types scripts/assert-required-env.ts` with the `--require` flags. No `npm ci` — the script has no imports.
- `retry: max: 2, when: [runner_system_failure, stuck_or_timeout_failure]`. Idempotent by construction.
- `rules:` default-branch push pipelines and the maintenance schedule (`$CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"`); `when: never` for MR pipelines. It asserts production refs, which an MR pipeline neither has nor needs.
- `deploy:` add the same command as the **first** entry of `script:`. The job extends `.push:deploy`, so decide at implementation time between two shapes and record the choice in the MR: (a) `before_script` on `deploy` if the component leaves that slot free, (b) `script:` prepend after inspecting the component's own `script`. The script prepend is preferred — it does not depend on how the component composes `before_script`. Do not add a `needs` entry to `deploy` and do not touch its `retry` block.
- `deploy_review:` unchanged.

### The parsing test

`scripts/assert-required-env.test.ts` loads `.gitlab-ci.yml` — there is no YAML dependency in `package.json`, so parse with a line scan exactly like the existing `scripts/*.test.ts` do, not by adding one:

1. `kit:assert-secrets` exists, is in `maintenance`, has `needs: []`-equivalent (no dependencies).
2. Its `script`/variables mention every name in `assert-required-env.ts`'s exported requirement list, so the job and the script cannot drift.
3. `deploy` invokes `scripts/assert-required-env.ts` exactly once.
4. `steward-review` has an `after_script` that contains `roles/steward/daily/` and `kit-memory`.

To make check 2 possible without spawning the script, export the requirement list from `assert-required-env.ts` as `export const REQUIRED` and keep the CLI flags derived from it, or (simpler, clearer) keep the list in the job YAML only and have the test read the flags out of the `script` block and cross-check them against a documented constant. Pick one at implementation time; export the constant, it is the smaller diff.

## 2. Cleanup exits non-zero when it failed to act

- `scripts/remove-archived-projects.ts`: count `deleted` and `failed` (`!res.ok && res.status !== 202`). Replace `Done. deleted=<n> dry-run=<bool>` with `deleted=<n> failed=<m> dry-run=<bool>` as the last line, and `process.exitCode = 1` when `failed > 0`. A `--dry-run` run always exits 0 (no requests were made).
- `scripts/cleanup-projects.ts`: the archive loop already sets `exitCode = 1`; add the `failed` counter and print `archived=<n> failed=<m> skipped=<m> dry-run=<bool>` as the last line so the trace states the outcome instead of requiring a reader to count `→ 403` lines.
- Both: pass `signal: AbortSignal.timeout(30_000)` on the mutation requests so one hung request cannot burn the nightly budget; on abort, count it as `failed` and keep going.
- Both: print the capability hint exactly once, on the first `403`: `hint: token lacks Owner on <group> — grants are a human action` with the group path and no token detail.
- **No `after_script` asserting `deleted > 0`.** A quiet night that succeeds is a correct night; the non-zero exit already covers the failure that matters.
- Per the spec's "Files", the summary must carry `deleted=… failed=…`: the summary line is the acceptance surface, so a rename of either field fails the test below.

## 3. Steward job goes red when no page was written

- `steward-review` gains an `after_script` that resolves `P=roles/steward/daily/$(date -u +%F).md`, reads `GET $CI_API_V4_URL/projects/slopkit%2Fkit-memory/repository/files/$(encodeURIComponent "$P")/raw?ref=main` with the job's existing `GITLAB_TOKEN`, and exits 1 with `MISSING $P` on non-2xx. `after_script` runs on failure too, so it must not mask the session's own failure: it reports only, never resets an already non-zero status positively — GitLab takes `after_script` failure as job failure, and leaves the job failed if the main script failed either way.
- `after_script` starts a fresh shell: set the header and any variable it needs inside the block, and keep it `set -u`-clean without `set -e` masking.
- The `slopkit/kit-memory` project path is spelled once, in this block.

## 4. Rides along (one block each)

- `templates/gitlab-ci/agentic.yml`: `retry: max: 2, when: [runner_system_failure, stuck_or_timeout_failure]` on `kit:refresh-webhooks` plus the one-line comment. Takes effect after the next `agency_ref` bump in child projects; say so beside the block.
- `deploy` / `deploy_review` `retry` blocks unchanged — no `script_failure` retry added, nothing invented about the 2026-10-17 clause.
- `refs/pipelines/<id>` prunes and `stuck_or_timeout_failure` on `started_at=null` are **reported**, not fixed: one paragraph addressed to the agentix runner owner, posted as a note on this MR. Not fixable from `.gitlab-ci.yml`.

## 5. Docs

- `AGENTS.md` § Package CI: one sentence pair — a secret a deploy needs is proven present by `kit:assert-secrets` and again at the head of `deploy`; a nightly cleanup that fails any deletion exits non-zero.
- `deploy.nix` header comment: the guard job and the deploy-head check are the contract; the `or ""` fallback exists so `nix eval` works locally and is evaluation-only.

## Tests

| File | Case |
|---|---|
| `scripts/assert-required-env.test.ts` | one absent ref → `MISSING KIT_TOKEN_OPERATOR`, exit 1; output contains no value, length, or prefix of the set value |
| same | empty string counts as absent |
| same | no `--require` → exit 2, usage on stderr |
| same | unknown flag → exit 2 |
| same | all present → exit 0 |
| same (YAML) | `kit:assert-secrets` is a named maintenance job; `deploy` invokes the script; job flags cover the exported requirement list; `steward-review` has the `after_script` |
| `scripts/remove-archived-projects.test.ts` | `--dry-run` exits 0 |
| same | stubbed `fetch` returning `403` for every `DELETE` → exit 1, prints `deleted=0 failed=2` |
| `scripts/cleanup-projects.test.ts` | stubbed `fetch` returning `403` for archive → exit 1, prints `archived=0 failed=<m>` |

Placement follows `vitest.config.ts` (`scripts/**/*.test.ts`). Run with `npm test`; lint `npm run lint`, types `npm run check:types`.

Implementing the CLI's `process.exit` inside tests: keep all logic in exported `main(argv, env, fetchImpl)`-shaped functions and have the shebang block call them, so the tests call the function and assert the return shape rather than spawning a subprocess. Use one subprocess test only for the usage-error exit code.

## Acceptance

- [ ] With `KIT_TOKEN_OPERATOR` unset, `kit:assert-secrets` is red and prints `MISSING KIT_TOKEN_OPERATOR`, with no value, length, or prefix in the trace.
- [ ] `assert-required-env.ts` with no `--require` exits non-zero with a usage error.
- [ ] `deploy` cannot run past a missing ref: it calls `scripts/assert-required-env.ts` before its own work, asserted by the YAML parsing test, and `kit:assert-secrets` names the missing ref as its own red job.
- [ ] `remove-archived-projects.ts --dry-run` exits 0; against a stubbed `fetch` returning `403` on every `DELETE` it exits 1 and prints `deleted=0 failed=2`.
- [ ] A `steward-review` job whose session writes no page for today is red and names `roles/steward/daily/<date>.md`.
- [ ] `npm run lint`, `npm run check:types`, `npm test` stay green.
- [ ] The runner-owner paragraph is posted on the MR.

## Explicitly out of scope

`slopkit/agency!68` (merge fan-out and split marker), `!45`'s two stranded fixes (`kit:ensure-identities` still `when: manual`; `scripts/wait-relay-ready.sh` exact-SHA equality), the 137 archived `dev-agency/test-*` projects (needs a human token-scope fix), `slopkit/rig`, runner configuration, yesterday's steward page, and any secret value move.

## Risks

- **The deploy-head check is a step, not a job.** `deploy`'s own red run names the missing ref and blocks the ship in the same pipeline; `kit:assert-secrets` gives the named job and the nightly signal. Neither alone covers both cases, which is why both are in.
- **`.push:deploy` composition.** If the component's `before_script` slot is occupied, the `script` prepend is the fallback; the parsing test asserts the invocation exists somewhere in `deploy`, so the choice cannot be silently lost.
- **Scheduled-run secrets stay invisible.** Schedule-scoped variables 403 for a Reporter reader, so a guard green on a push pipeline can still leave a scheduled run blind. The guard asserts what the job receives, which is the most this repo can prove — say so in the MR note rather than claiming coverage.
- **`after_script` timing.** It runs after the session, so it is a snapshot; steady write latency lands in the run that reports it next, not this one.
