---
title: CI jobs that prove they did the work, not just that they exited
status: "status::draft"
kind: task
spec: steward-gated-ci-guards
source_mr_iid: 69
split_from_mr_iid: 69
---
Spec: `.slopkit/specs/steward-gated-ci-guards/SPEC.md` (spec MR !69), items 1–3. Delivery shape: single task, no epic, no milestone.

**Outcome:** the three CI checks that stand between an agent's work and the live forge can no longer end a pipeline green having done nothing. A deploy's required refs are proven present by a named red job; a cleanup that fails every deletion exits non-zero; the steward job goes red when its session wrote no page for today.

**Files:** `.gitlab-ci.yml`, `scripts/assert-required-env.ts` (new), `scripts/remove-archived-projects.ts`, `scripts/cleanup-projects.ts`, `deploy.nix` (header comment only), `templates/gitlab-ci/agentic.yml` (`kit:refresh-webhooks` retry block), and colocated tests under `scripts/*.test.ts`.

## 1. `kit:assert-secrets` — refs proven present before the deploy

- New `scripts/assert-required-env.ts`, run under `node --experimental-strip-types` like the other scripts. Boolean `--require NAME` flags only, so no value is re-declared in the job. Output is names only — `MISSING KIT_TOKEN_OPERATOR` per absent ref, sorted — then `exit 1`. It never echoes a value, a length, or a prefix. Unknown flags and an empty requirement list are usage errors: a guard that asserts nothing must not pass.
- New job `kit:assert-secrets`, stage `maintenance`, `extends: .test_node`, `needs: []`. It declares the *same* job-level variables the deploy job receives (`GITLAB_TOKEN: $RELAY_GITLAB_TOKEN`, `RIG_RUNTIME_TOKEN: $RIG_RUNTIME_TOKEN`, …) — the point is to prove availability *to deploy*, not availability to a maintainer. Runs on the default-branch pipeline and the maintenance schedule. `retry: when: [runner_system_failure, stuck_or_timeout_failure]` (idempotent by construction).
- `deploy` and `deploy_review` gain the guard in `needs`, so a missing ref is a named red job instead of a manifest error two stages later.
- **Ordering check at implementation time.** `deploy` is `stage: deploy`; GitLab requires a `needs` target in an earlier or equal stage, and `steward-review` in `maintenance` already shows a later stage cannot be a dependency. Default to the shape the spec proposes and verify with the pipeline; if GitLab rejects the edge, the fallback is the deploy's own `before_script` calling the same script — **not** a downgrade to a warning.
- `deploy.nix` keeps its `or ""` so `nix eval` works locally; the header says the guard job is the contract and the fallback is evaluation-only. No value moves.
- Requirement list starts at what the relay and scheduled jobs actually read today, plus the two live role PATs (operator, steward). The other seven `KIT_TOKEN_<ROLE>` refs are declared in `deploy.nix` and read by nothing — do not assert them here.

## 2. Cleanup exits non-zero when it deleted nothing of what it tried

- `scripts/remove-archived-projects.ts` and `scripts/cleanup-projects.ts` both end with a machine-readable summary — `archived=<n> skipped=<n> failed=<m>` / `deleted=<n> failed=<m> dry-run=<bool>` — and set `process.exitCode = 1` when `failed > 0`. Same shape as the archive fix in `2e25983`, applied to the step that was missed (job `75995`: `Done. deleted=0 dry-run=false`, `Job succeeded` after 137 `403`s).
- Add a request timeout on the `DELETE` so one hung request cannot burn the nightly budget, and print the token's missing capability as a hint on the first `403` only (once, not per project). The actual grant on `slopkit/dev-agency` is a human action, out of scope.
- **No `after_script` asserting `deleted > 0`.** A zero-deletion night that succeeds is a correct night (nothing old enough); asserting it would red the job every quiet week.

## 3. Steward job goes red when no page was written

- `steward-review` gains an `after_script` that asserts `roles/steward/daily/$(date -u +%F).md` exists on `slopkit/kit-memory` `main`, read through `GET /projects/slopkit%2Fkit-memory/repository/files/<path>/raw?ref=main`. Non-2xx is a red job naming the path.
- Scope note: the check runs inside the steward job, so it is a snapshot — it does not cover a page written *after* the job ends. That follow-up (checking yesterday's path from the next run) is deliberately not in this task.

## 4. Rides along (one block each)

- `templates/gitlab-ci/agentic.yml`: `retry` block on `kit:refresh-webhooks`, plus a matching comment line. Takes effect only after the next `agency_ref` bump in child projects.
- `deploy` / `deploy_review` keep their existing `retry` blocks unchanged — no `script_failure` retry is added, and nothing is invented to explain why the 2026-10-17 clause did not fire.
- The `refs/pipelines/<id>` prunes and `stuck_or_timeout_failure` on `started_at=null` are **reported** to the runner owner (agentix host) as a one-paragraph note on the task MR. They are not fixable from `.gitlab-ci.yml`.

## Tests

- `scripts/assert-required-env.test.ts`: missing ref → names only, exit 1; no value, length, or prefix in output; no `--require` → usage error, non-zero.
- `scripts/remove-archived-projects.test.ts`: `--dry-run` exits 0; a stubbed `fetch` returning `403` for every `DELETE` exits 1 and prints `deleted=0 failed=2`.
- `scripts/cleanup-projects.test.ts`: `failed=<m>` summary line and exit code.
- One parsing test reading `.gitlab-ci.yml`: the guard → deploy `needs` edge (or the `before_script` fallback) and the steward `after_script` exist.
- Placement follows `vitest.config.ts` (`scripts/**/*.test.ts`); lint is `npm run lint` (oxlint, type-aware).

## Acceptance

- [ ] With `KIT_TOKEN_OPERATOR` unset in a job environment, `kit:assert-secrets` is red and prints `MISSING KIT_TOKEN_OPERATOR`, with no value, length, or prefix in the trace.
- [ ] `assert-required-env.ts` with no `--require` exits non-zero with a usage error.
- [ ] `deploy` does not run when `kit:assert-secrets` failed — asserted by the YAML parsing test and by one real pipeline after merge.
- [ ] `remove-archived-projects.ts --dry-run` still exits 0; against a stubbed `fetch` returning `403` for every `DELETE` it exits 1 and prints `deleted=0 failed=2`.
- [ ] A `steward-review` job whose session writes no page is red and names `roles/steward/daily/<date>.md`.
- [ ] `npm run lint`, `npm run check:types`, `npm test` stay green.

## Docs

- `AGENTS.md` § Package CI (one paragraph: a secret a deploy needs is proven present by a named job; a nightly job that deletes nothing is red) and the comment beside `kit:refresh-webhooks`.

## Explicitly out of scope

`slopkit/agency!68` (merge fan-out and split marker), `!45`'s two stranded fixes (`kit:ensure-identities` still `when: manual`; `scripts/wait-relay-ready.sh` exact-SHA equality), the 137 archived `dev-agency/test-*` projects (needs a human token-scope fix), `slopkit/rig`, runner configuration, and any secret value move.

## Risks

- **Stage ordering.** The guard → deploy `needs` edge may be rejected because `deploy` runs in the `deploy` stage; the fallback is `before_script`, which weakens "a named job" to "a named step" but keeps the failure early and red.
- **The scheduled-run secrets stay invisible.** Schedule-scoped variables 403 for a Reporter reader, so a guard that passes on a push pipeline can still leave a scheduled run blind. The guard asserts what the job receives, which is the most this repo can prove.
