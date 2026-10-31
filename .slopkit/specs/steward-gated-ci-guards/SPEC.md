---
mr_iid: 69
---

# The jobs that stand between a merge and the live forge report success without doing anything

Three checks in this repo decide whether an agent's work reaches the live relay, and each can end a
pipeline green having done nothing: a deploy that passes because a required secret is absent, a
nightly cleanup that deleted zero of 137 projects and exited 0, a steward run whose session wrote no
page. A fourth failure outside this repo's YAML — a job that never got its sources — cannot be fixed
here at all.

The through-line is one the `steward-unsplit-epics` spec names for fan-out: an ack (the job exited)
is being read as the work (the forge changed).

## Evidence base

Read from `main` = `2e25983` (2026-10-19T09:01Z), which `GET https://relay.slopkit.dev/health`
reports as `ok 2e25983ec245…` — this is what production runs. Jobs re-hosted at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`; the trace snippets below are copied
from them. Secrets are named, never quoted.

- `deploy.nix:15-55` declares `GITLAB_TOKEN`, `RIG_RUNTIME_TOKEN`, `KIT_WEBHOOK_TOKEN`,
  `FLUE_DATABASE_URL` and nine `KIT_TOKEN_<ROLE>` values as `variables.X or ""`. The deploy is green
  whenever every ref it reads happens to be set, and no job exists whose purpose is to say one is
  missing.
- Of those nine role PATs, eight have no consumer in this repo: `relay/dispatch.ts:247` forwards
  `KIT_TOKEN_<ROLE>` for dispatchable roles and `steward-env.ts` forwards the steward's, so
  scaffolder/planner/developer/reviewer/tester/documenter/guardian PATs are declared in `deploy.nix`
  and read by nothing. Operator and steward are the two that are load-bearing today.
- `cleanup-projects` (`.gitlab-ci.yml:296-316`) and `steward-review` (`:318-333`) have no
  `after_script` that turns "0 of 137" or "no page written" into a red job.
- `.gitlab-ci.yml:245-263` (`deploy`) and `:266-285` (`deploy_review`) carry a `retry` block that did
  not produce a running job on 2026-10-17 (see item 3).

## Scope and non-goals

One refactor-shaped change to the CI surface: one guard job, one step-gating helper, two `after_script`
assertions, one summary line. No agent role, no prompt, no tool ACL, no secret value moved.

Out of scope, deliberately:

- **`slopkit/agency!68`.** It owns the merge fan-out and the split marker. Nothing here overlaps it,
  and this spec must not be read as a competing shape.
- **`!45` and its two stranded fixes** (`kit:ensure-identities` still `when: manual` at
  `.gitlab-ci.yml:343`; `scripts/wait-relay-ready.sh` still demanding exact SHA equality). Item 1 will
  *report* that class of drift; it does not change those jobs.
- **The 137 archived `dev-agency/test-*` projects.** Item 2 makes the failure loud; the deletions need
  a human to fix token scope. This spec never touches the token.
- **`slopkit/rig`.** Same exclusion as the previous spec.
- **Runner configuration and the `slopkit/push` component.** Item 3's real fix lives outside this repo;
  see that item for why.
- **`templates/gitlab-ci/agentic.yml`'s `kit:refresh-webhooks`** (the job that actually failed with
  `HTTP 503 … expected flush after ref listing` in `75513`). It is edited in the agency include, so a
  retry added here only takes effect after the next `agency_ref` bump in every child project; it rides
  along in item 1 only as a one-block addition, not as its own work item.

## 1. A job proves a deploy's required refs are present before the deploy runs

**Observation.** `deploy` fails *after* building the manifests when a ref it reads is unset, and the
failure names one variable per run. Fixing that variable reveals the next. Nothing proves the whole
set is there, and no job exists whose purpose is to say so.

**Evidence.**

- Job `75316` (pipeline `15840`): `ERROR: empty app.env values (set GitLab CI/CD variables for
  variables.* refs): - KIT_TOKEN_OPERATOR`. Jobs `75293` (`15836`) and `75425` (`15864`) failed the
  same way across three pushes and one nightly schedule, and `022ea17` merged before any of them.
- A maintainer-level reader (`kit-steward`, Reporter) gets the project variable list but `403` on
  `GET /projects/slopkit/agency/pipeline_schedules/12/variables` and on `GET /groups/slopkit/variables`.
  The values a scheduled pipeline runs with are invisible to every agent that debugs a scheduled
  failure — which is how today's cleanup bug was reported fixed while it was not.
- The declarative source of the shape already exists: `deploy.nix` lists every `variables.*` ref, and
  `layers/agency/default.nix:54-99` / `layers/operator-kit/default.nix:60-99` mark each secret
  `required = true|false`. The CI settings are reconciled against neither.

**Proposed change.**

1. New `scripts/assert-required-env.ts`, run under Node strip-types like the other scripts, taking
   boolean flags so no value is ever re-declared in the job:

   ```bash
   node --experimental-strip-types scripts/assert-required-env.ts \
     --require RELAY_GITLAB_TOKEN --require GITLAB_GROUP_ACCESS_TOKEN \
     --require RIG_RUNTIME_TOKEN --require KIT_WEBHOOK_TOKEN \
     --require FLUE_DATABASE_URL --require KIT_TOKEN_STEWARD \
     --require KIT_TOKEN_OPERATOR
   ```

   Output is names only: `MISSING KIT_TOKEN_OPERATOR` per absent ref, sorted, then `exit 1`. It never
   echoes a value, a length, or a prefix. Unknown flags and an empty requirement list are usage
   errors (a guard that asserts nothing must not pass).
2. New job `kit:assert-secrets`, stage `maintenance`, `extends: .test_node`, `needs: []`, runs on the
   default-branch pipeline and on the maintenance schedule, declares the **same job-level variables the
   deploy job receives** (`GITLAB_TOKEN: $RELAY_GITLAB_TOKEN`, `RIG_RUNTIME_TOKEN: $RIG_RUNTIME_TOKEN`,
   …). That is the whole point: it proves availability *to deploy*, not availability to a maintainer.
3. `deploy` and `deploy_review` gain the guard as a `needs` entry on the default branch, so a missing
   ref is a named red job in the maintenance stage instead of a manifest error two stages later. This
   needs an ordering check at implementation time: `deploy` is `stage: deploy`, `steward-review` shows
   an earlier stage cannot wait on a later one, so the guard runs in an earlier stage than `deploy` (see
   Open question 2 for the shape). If GitLab rejects the ordering, the fallback is the deploy's own
   `before_script` calling the same script — *not* a downgrade to a warning.
4. `deploy.nix` keeps its `or ""` so `nix eval` works locally; the file header says the guard job is the
   contract and the fallback is evaluation-only. No value moves.
5. The requirement list starts at what the relay and the scheduled jobs actually read today (item 1's
   script) plus the two live role PATs (operator, steward — the ones with consumers). Adding the other
   seven roles is one `--require` each, gated on wiring their tokens to a consumer first; asserting refs
   nothing reads would make tomorrow's guard fail for no reason.

**Priority: P1.** This is the failure that silently un-ships an agent: the operator session existed in
code for a day while every session it created would have had no GitLab credential.

## 2. The nightly cleanup fails when it deletes nothing, and the steward says so

**Observation.** `2e25983` ("fail cleanup when project archiving fails") made the *archive* step
strict. The *delete* step ran 137 deletions, got `403` on every one, and exited 0. The job is green and
the backlog it exists for grew.

**Evidence.**

- Job `75995` (pipeline `15962`, today's daily maintenance): `Found 137 / 140 archived to delete`,
  `- slopkit/dev-agency/test-mv9mfxys-f2f6yp`, `→ 403 {"message":"403 Forbidden"}`, then
  `Done. deleted=0 dry-run=false` and `Job succeeded`.
- `scripts/remove-archived-projects.ts:88-104` counts `deleted` and prints it; it never sets
  `exitCode`. `scripts/cleanup-projects.ts:82-93` sets `exitCode = 1` but prints no `failed=<m>`.
- Its sibling `75996 steward-review` in the same pipeline printed `steward-daily create … pruned=0` and
  `Job succeeded`.

**Proposed change.**

1. `remove-archived-projects.ts` and `cleanup-projects.ts` both end with a machine-readable summary —
   `archived=<n> skipped=<n> failed=<m>` / `deleted=<n> failed=<m> dry-run=<bool>` — and
   `process.exitCode = 1` when `failed > 0`. Same shape as the archive fix in `2e25983`, applied to the
   step that was missed.
2. Hardening the same scripts need anyway: the `DELETE` gets a timeout so one hung request cannot burn
   the nightly budget, and the first `403` prints the token's missing capability as a hint (once, not
   per project) — the fix is a human granting Owner on `slopkit/dev-agency`, which this spec does not
   do.
3. `cleanup-projects` gets no `after_script` assertion for `deleted > 0`. The script's own non-zero exit
   already covers `failed > 0`, and "found archived projects but deleted none" is exactly the `403`
   case that exits non-zero anyway. A zero-deletion night that *succeeds* is a correct night: there was
   nothing old enough. Asserting `deleted > 0` would red the job every quiet week.
4. `steward-review` gets an `after_script` that asserts the steward's page exists on
   `slopkit/kit-memory` `main` for today: `roles/steward/daily/$(date -u +%F).md`, read through
   `GET /projects/slopkit%2Fkit-memory/repository/files/<path>/raw?ref=main`. Non-2xx is a red job naming
   the path. Today's job succeeded at 02:04:53 before any page existed, and this is the only place that
   can say "the steward ran and wrote nothing". Since it re-fetches inside the running job it is still a
   snapshot; see Open question 3.

**Priority: P1 for (1) and (2)** — a green job that did nothing is worse than a red one — **P2 for (4)**,
the guard that would have caught the four missing pages recorded on 2026-10-19.

## 3. A job that cannot fetch its own sources: the in-repo part is one summary line

**Observation.** Replayed and long-queued jobs failed in `get_sources` with
`fatal: couldn't find remote ref refs/pipelines/<id>`, and one scheduled run of three jobs was charged
`stuck_or_timeout_failure` after 1h57m in the queue. The retry clause that already exists on `deploy`
never produced a running job.

**Evidence.**

- `75691` `deploy`, `75693` `steward-review`, `75695` `deploy`, `75692` `cleanup-projects` — all four
  failed at `get_sources` with `fatal: couldn't find remote ref refs/pipelines/1590{5,6}`. Pipeline
  `15905` is `source=schedule`, `ref=main`, `sha=d7841c68`; `git ls-remote origin refs/pipelines/15905`
  returns nothing today, and `15906` has the same sha. Two scheduled pipelines shared one commit and
  their pipeline refs were pruned before the next day's runs.
- Jobs `75722` `deploy`, `75723` `cleanup-projects`, `75724` `steward-review` (pipeline `15910`):
  `failure_reason=stuck_or_timeout_failure`, `started_at=null`, `queued_duration=7015.85` s. The
  deploy's existing `retry` already lists `stuck_or_timeout_failure`, and `75726` — the next run of the
  same job — ended the same way. **The clause was present and did not fire.** Nothing in a trace can say
  why a job that never started was not retried.
- `75513 kit:ensure-webhook` failed in `get_sources` with `HTTP 503 … expected flush after ref listing`
  — the Gitaly blip `!67` / `3c7e538` merged for, in a job with no retry.
- Same run, second symptom: `75719 flake-checks` and `75720 test-node` failed `script_failure` on
  `d7841c68`, while `15887` on the same commit was green the day before. Recorded as **not reproduced**:
  an unexamined failure is not evidence for a fix.

**Proposed change.** Only what this repo can actually enforce:

1. Any new job from this spec that has a single retry-safe action (`kit:assert-secrets`) gets
   `retry: when: [runner_system_failure, stuck_or_timeout_failure]` like its neighbours. Checking seven
   env vars is idempotent by construction.
2. `deploy` / `deploy_review` keep their existing `retry` block unchanged. No `script_failure` retry is
   added, and nothing is invented to explain why the 10-17 clause did not fire: a retry that already
   lists the failure reason and did not retry is a runner or server-side fact, and a second YAML block
   would only be a guess dressed as a fix. This is the one place where the original proposal's change
   (retrying `script_failure`, which counts `get_sources` exit 128 on a shell executor) is dropped: it
   also retries real script failures on the job that ships production.
3. The `refs/pipelines/<id>` prunes and `stuck_or_timeout_failure` on `started_at=null` are reported to
   the runner owner (the agentix host) as a one-paragraph note on this MR. Being honest about "not
   fixable in this repo" is the deliverable.

**Priority: P2 — reduced from P1.** None of the four symptoms can be reproduced or fixed from
`.gitlab-ci.yml`, and item 1 (the guard job, which runs early and fast) is the better answer for "the
night produced nothing": it runs before the night's other jobs and goes red if its own refs are missing.

## 4. Recorded measurement, not planned work: the steward's own tool error rate

Job `75996` and the 2026-10-19 steward session agree on the shape: the steward posts more tool errors
than any other role. This run (`agents/steward/kit-cron-steward-2026-10-20`): `toolCalls=6, toolErrors=3`,
mostly `glab` calls answered `403` by a Reporter-scoped PAT (pipeline-schedule variables, group variables)
and two `glab` invocations that needed `GITLAB_HOST` exported first. Not proposed as work here: the fix is
permission, not code, and the Reporter scope is deliberate. If it is picked up later, the first step is to
count failures per tool name, not to widen the PAT.

## Files

- `.gitlab-ci.yml` — `kit:assert-secrets`; `needs`/stage wiring so `deploy` and `deploy_review` cannot
  run past a failed guard; `steward-review` `after_script` page assertion.
- `scripts/assert-required-env.ts` (new) — names only, exits 1 on any missing ref, usage error on an
  empty list.
- `scripts/remove-archived-projects.ts`, `scripts/cleanup-projects.ts` — non-zero exit on any failed
  deletion, `deleted=… failed=…` summary, request timeout.
- `deploy.nix` — header comment pointing at the guard job. No value changes.
- `templates/gitlab-ci/agentic.yml` — retry block on `kit:refresh-webhooks` (rides along; takes effect
  after the next `agency_ref` bump in child projects).
- Tests: `scripts/assert-required-env.test.ts`, `scripts/remove-archived-projects.test.ts` (summary
  line + exit code against a stubbed `fetch`), `scripts/cleanup-projects.test.ts`, and one parsing test
  in the same file's suite that reads `.gitlab-ci.yml` and asserts the guard → deploy `needs` edge and
  the steward `after_script` exist. Test placement follows `vitest.config.ts`, which includes
  `scripts/**/*.test.ts` and not `tests/`.
- Docs: `AGENTS.md` § Package CI (one paragraph: a secret a deploy needs is proven present by a named
  job; a nightly job that deletes nothing is red), and the matching line in the agentic template's
  comment where `kit:refresh-webhooks` lives.

## Acceptance

- [ ] With `KIT_TOKEN_OPERATOR` unset in a job environment, `kit:assert-secrets` is red and prints
      `MISSING KIT_TOKEN_OPERATOR`, with no value, length, or prefix in the trace.
- [ ] `assert-required-env.ts` with no `--require` exits non-zero with a usage error.
- [ ] `deploy` does not run when `kit:assert-secrets` failed (asserted by the YAML parsing test, and by
      one real pipeline after merge).
- [ ] `remove-archived-projects.ts --dry-run` still exits 0; against a stubbed `fetch` returning `403`
      for every `DELETE` it exits 1 and prints `deleted=0 failed=2`.
- [ ] A `steward-review` job whose session writes no page is red and names `roles/steward/daily/<date>.md`.
- [ ] `npm run lint`, `npm run check:types`, `npm test` stay green.

## Delivery shape

- Size: small. One CI file, two new small scripts, two exit paths, one comment; roughly a day.
- Shape: single-task — one `kit::task`, no epic, no milestone.
- Rationale: item 3 shrank to a retry block and a note, item 2 lost its `after_script`, and what remains
  is one guard job plus two exit codes in files that already share a test suite. Splitting them would
  cost four agent rounds to save one.

## Research

A pipeline must treat a job's exit as an observation, not a verdict: non-destructive validation jobs
that verify secret *retrieval* on every pipeline change are the recommended shape for catching this
class of drift ([CI CD Secrets Management Best Practices
2026](https://khimananda.com/blog/ci-cd-secrets-management-best-practices)). Missing environment values
are listed first among the causes of broken pipelines, with the fix being an explicit check rather than a
later failure ([CI/CD Pipeline Is Broken: How to Debug and Fix GitHub Actions, Jenkins & ArgoCD Failures
(2026)](https://devopsboys.com/blog/cicd-pipeline-debugging-guide-2026)). Protected and scoped CI/CD
variables are only available where the docs say they are, and a maintainer-level reader can still be blind
to schedule-scoped values ([GitLab CI/CD variables](https://docs.gitlab.com/ci/variables/)), while the
schedule API's variable endpoints are known to 403 for non-user tokens
([GitLab#385997](https://gitlab.com/gitlab-org/gitlab/-/work_items/385997)). The `refs/pipelines/<id>`
"couldn't find remote ref" failure is a long-standing shared-runner condition rather than a repo fault
([GitLab#36123](https://gitlab.com/gitlab-org/gitlab/-/issues/36123),
[GitLab#593383](https://gitlab.com/gitlab-org/gitlab/-/work_items/593383)). A retry policy is only as
good as the failure reason it is matched against, which is why `stuck_or_timeout_failure` appearing on a
job that never started is a server-side report to chase rather than a YAML change to make
([Retry failed jobs](https://docs.gitlab.com/ci/yaml/#retry)). Declarative, version-controlled baselines
beat manual provisioning for exactly this reason: the drift is reported by the repo, not discovered by an
outage ([Environment Sync, Secrets & CI Parity](https://www.local-environment-automation.com/environment-sync-secrets-ci-parity/)).

## Open questions for the human

1. **Second-class PATs.** Eight of the nine `KIT_TOKEN_<ROLE>` refs in `deploy.nix` have no consumer in
   this repo. Should the guard assert all nine now (a ref nothing reads failing the nightly), or only the
   two with consumers (operator, steward) — my proposal — and grow as each role's token gets wired?
2. **Guard placement.** GitLab needs a `needs` target in an earlier or equal stage, and `deploy` is the
   `deploy` stage. Acceptable options: move `kit:assert-secrets` to `test` on default-branch pipelines
   (costs a duplicate `test-node`-style run), or keep it in `maintenance` and put the same script in
   `deploy`'s `before_script` (no `needs` edge, but the failure is still named and early). Which do you
   prefer?
3. **Steward page assertion.** The check runs inside the steward job, so it proves the page existed at
   that moment. Do you want the morning's *observed* lateness (page written after the job ended) solved
   too? That needs a check in the next day's run over yesterday's path — a second item, not this one.
