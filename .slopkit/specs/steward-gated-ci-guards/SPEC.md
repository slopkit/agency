# The jobs that stand between a merge and the live forge report success without doing anything

Three separate checks in this repo decide whether an agent's work reaches the live relay, and all
three can end a pipeline green having done nothing: a deploy that passes because a required secret
is simply absent, a replayed job that never got its sources, and a nightly cleanup that deleted
zero of 137 projects and exited 0. A fourth check — the steward's own run — does nothing at all
when its ref is missing and is charged as a success.

Each item below has a live job or a diff behind it. The through-line is the one the
`steward-unsplit-epics` spec names for fan-out: an ack (the job exited) is being read as the work
(the forge changed).

## Evidence base

Read from `main` = `2e25983` (2026-10-19T09:01Z), which `GET https://relay.slopkit.dev/health`
reports as `ok 2e25983ec245…` — this is what production runs. Selected jobs re-hosted at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`; the trace snippets below are copied
from them. Secrets are named, never quoted.

- `deploy.nix:15-55` declares `GITLAB_TOKEN`, `RIG_RUNTIME_TOKEN`, `KIT_WEBHOOK_TOKEN`,
  `FLUE_DATABASE_URL` and nine `KIT_TOKEN_<ROLE>` values as `variables.X or ""`. The deploy job is
  green whenever every ref it reads happens to be set, and there is no job whose purpose is to say
  that a ref is missing.
- `.gitlab-ci.yml:245-263` (deploy) and `:266-285` (deploy_review) carry a `retry` block that does
  not cover `stuck_or_timeout_failure` arriving as a *queued* job (see item 1's 10-17 evidence).
- `.gitlab-ci.yml:318-333` (`steward-review`) and `:296-316` (`cleanup-projects`) have no
  `after_script` that turns "0 of 137" into a red job, and no job reports that the steward's own
  run never happened.

## Scope and non-goals

One refactor-shaped change to the CI surface: two guard jobs, one `after_script` assertion, two
`retry` additions. No agent role, no prompt, no tool ACL.

Out of scope, deliberately:

- **`slopkit/agency!68`.** It owns the merge fan-out and the split marker. Nothing here overlaps
  it, and this spec must not be read as a competing shape.
- **`!45` and its two stranded fixes** (`kit:ensure-identities` still `when: manual` at
  `.gitlab-ci.yml:343-355`; `scripts/wait-relay-ready.sh` still demanding exact SHA equality).
  Item 3 adds a *drift reporter* that would make that staleness self-reporting; it does not change
  the job.
- **The 137 archived `dev-agency/test-*` projects.** Item 4 makes the failure visible; the
  deletions need the `GITLAB_CLEANUP_TOKEN` scope fixed by a human.
- **`slopkit/rig`.** Same exclusion as the previous spec.

## 1. A secret a deploy needs is proven present before the deploy runs — and the secret store says which secrets exist

**Observation.** `deploy` fails *after* building the manifests when a ref it reads is unset, and
the failure names one variable per run. Fixing that variable reveals the next. Nothing proves the
whole set is there.

**Evidence.**

- Job `75316` (2026-10-15T02:04, pipeline `15840`): `ERROR: empty app.env values (set GitLab CI/CD
  variables for variables.* refs): - KIT_TOKEN_OPERATOR`.
- Jobs `75293` (pipeline `15836`, 21:31) and `75425` (pipeline `15864`, next morning 07:22): the
  same failure, same variable, until `022ea17` (`fix(operator): provision KIT_TOKEN_OPERATOR to the
  relay`) merged on 2026-10-14. So the value the relay needs for the operator's session credential
  was absent across at least three pushes and one nightly schedule.
- The source of truth for the *shape* of that secret set is declarative and complete: `deploy.nix`
  lists every input, and `layers/operator-kit/default.nix:63-99` lists the operator's required
  secrets with `required = true|false`. The CI settings are not reconciled against either.
- On 2026-10-20 a project maintainer (`kit-steward`, Reporter) cannot see the settings that hold
  the values: `GET /projects/slopkit/agency/variables` returns the list, but
  `GET /projects/slopkit/agency/pipeline_schedules/12/variables` returns
  `403 {"message":"403 Forbidden"}`, and `GET /groups/slopkit/variables` returns 403 for the same
  caller. The variables a scheduled pipeline actually runs with are invisible to every agent that
  debugs a scheduled failure, which is why today's cleanup bug (item 4) was reported as fixed
  while it was not.

**Proposed change.**

1. New job `kit:assert-secrets`, stage `maintenance`, `extends: .test_node`, `needs: []`, runs on
   the default branch and on schedules, `resource_group` unset:

   ```bash
   # scripts/assert-required-env.sh — names only, never values.
   for name in GITLAB_TOKEN RIG_RUNTIME_URL RIG_RUNTIME_TOKEN KIT_WEBHOOK_TOKEN \
               FLUE_DATABASE_URL $(printf 'KIT_TOKEN_%s ' OPERATOR STEWARD SCAFFOLDER \
                 PLANNER DEVELOPER REVIEWER TESTER DOCUMENTER GUARDIAN); do
     if [ -z "${!name:-}" ]; then echo "MISSING $name" >> "$MISSING_FILE"; fi
   done
   [ -s "$MISSING_FILE" ] && { sort -u "$MISSING_FILE"; exit 1; }
   ```

   The job runs with `GITLAB_TOKEN: $RELAY_GITLAB_TOKEN` and the same job-level variables the
   `deploy` job receives, so it proves *availability to deploy*, not availability to a maintainer.
2. `deploy` and `deploy_review` gain `needs: [{job: kit:assert-secrets, artifacts: false}]` on the
   default branch, so a missing ref is a named red job in the maintenance stage instead of a
   manifest error two stages later.
3. `deploy.nix` keeps its `or ""` for evaluation, but the file's header comment says the guard job
   is the contract and the fallback exists only so `nix eval` works locally. No value moves.
4. Add `retry: when: [runner_system_failure, stuck_or_timeout_failure]` to `kit:assert-secrets`
   like its neighbours.

**Priority: P1.** This is the class of failure that silently un-ships an agent: the operator
session existed in code for a day while every session it created would have had no GitLab
credential.

## 2. A job that cannot fetch its own sources fails loudly, and a stuck deploy retries

**Observation.** Replayed and long-queued jobs failed in `get_sources` with
`fatal: couldn't find remote ref refs/pipelines/<id>`, and one scheduled run of three jobs was
charged `stuck_or_timeout_failure` after 1h57m in the queue. Both then burned a night of schedules.

**Evidence.**

- `75691` `deploy`, `75693` `steward-review`, `75695` `deploy`, `75692` `cleanup-projects` — all
  four failed at `get_sources` with `fatal: couldn't find remote ref refs/pipelines/1590{5,6}`.
  Pipeline `15905` is `source=schedule`, `ref=main`, `sha=d7841c68`; `git ls-remote origin
  refs/pipelines/15905` returns nothing today, and pipeline `15906` has the same `sha`. Two
  scheduled pipelines shared one commit (`d7841c68`, merged 2026-10-15T14:08) and their pipeline
  refs were pruned before the 10-16 runs of those same refs.
- Jobs `75722` `deploy`, `75723` `cleanup-projects`, `75724` `steward-review` (pipeline `15910`,
  2026-10-17T02:03): `status=failed`, `failure_reason=stuck_or_timeout_failure`,
  `started_at=null`, `queued_duration=7015.85` s, `finished_at=2026-10-17T04:00`. The deploy's
  existing `retry` lists `stuck_or_timeout_failure`, yet `75726` (the 05:03 run of the same job)
  also ended `stuck_or_timeout_failure` — the retry never produced a running job, so nothing in
  the trace can say why.
- Same run, second symptom: `75719 flake-checks` and `75720 test-node` (pipeline `15906`) failed
  `script_failure` at 06:32 on `d7841c68`; `flush` of `d7841c68` at 05:03 was `2e25983`'s
  predecessor, while `15887` (same commit, `web`, 10:19 the day before) was green. Those two are
  recorded as **not reproduced** — the traces were not collected before this run, and an
  unexamined failure is not evidence for a fix.
- The scheduled `kit:ensure-webhook` job `75513` (pipeline `15880`) failed in `get_sources` with
  `HTTP 503 … expected flush after ref listing` — the same Gitaly blip `!67` / `3c7e538` were
  merged for, arriving in a job that had no retry.

**Proposed change.**

1. `deploy`, `deploy_review`, `stop_review` and `kit:ensure-webhook` share one hidden base,
   `.ci.git_source_retry`, with
   ```yaml
   retry:
     max: 2
     when: [runner_system_failure, stuck_or_timeout_failure, script_failure]
     exit_codes: []   # 128 from get_sources only; do not retry a 1 from a script
   ```
   GitLab counts a `get_sources` failure as `runner_system_failure` only when the runner reports
   it; on a shell executor it is `script_failure` with exit 128. A `before_script` guard cannot run
   because the failure precedes it, so the retry is the only lever. Where `script_failure` retry
   would mask a real failure, the job's own script ends with an explicit non-zero code the retry
   block excludes.
2. `steward-review` and `cleanup-projects` gain `timeout: 45m` and the same retry, so a job that
   never starts is retried rather than charged to the night.
3. The nightly schedule has no watchdog today. `kit:assert-secrets` (item 1) gains one final line:
   it fails when `$CI_PIPELINE_SOURCE == "schedule"` and the pipeline is the 02:03 one and neither
   `steward-review` nor `cleanup-projects` has a green job for today by its own start — read via
   `GET /projects/:id/pipelines?source=schedule&updated_after=…`. Names the missing role instead of
   leaving an empty morning.

**Priority: P1.** Four jobs in one night, three of them the only daily agents, and the retry clause
that already existed did not fire.

## 3. The nightly cleanup fails when it deletes nothing, and the steward says so in its own page

**Observation.** `2e25983` ("fail cleanup when project archiving fails") made the *archive* step
strict. The *delete* step ran 137 deletions, got `403` on every one, and exited 0. The job is green
and the backlog it exists for grew.

**Evidence.**

- Job `75995` (pipeline `15962`, 2026-10-20T02:05, today's daily maintenance):

  ```
  Found 137 / 140 archived to delete
  - slopkit/dev-agency/test-mv9mfxys-f2f6yp (2026-10-15T14:15:55.334Z)
    → 403 {"message":"403 Forbidden"}
  …
  Done. deleted=0 dry-run=false
  Job succeeded
  ```

- Its sibling `75996` `steward-review` in the same pipeline printed
  `steward-daily create id=d564dc36-… pruned=0` and `Job succeeded`.
- `cleanup-projects` runs with `GITLAB_TOKEN: $GITLAB_CLEANUP_TOKEN`
  (`.gitlab-ci.yml:301-303`). The 403s say that token is not Owner-capable on
  `slopkit/dev-agency` — the exact thing the comment above it says the token is for. The value is
  a secret; this spec does not read it.

**Proposed change.**

1. `scripts/remove-archived-projects.ts` (and `scripts/cleanup-projects.ts`) exit non-zero when
   `failed > 0`, printing `deleted=<n> failed=<m>` — same shape as the archive fix in `2e25983`,
   applied to the step that was missed.
2. `cleanup-projects`'s `after_script` asserts `failed=0` and, on the schedule, that
   `deleted > 0` whenever `found > 0`; either miss is red with the count, never a secret.
3. `steward-review`'s `after_script` asserts that `roles/steward/daily/$(date -u +%F).md` exists on
   `slopkit/kit-memory` `main` after the CLI returns. Today's job succeeded at 02:04:53, before any
   page existed; the job is the only place that can say "the steward ran and wrote nothing".
4. `docs/` and `relay/README.md` need no change.

**Priority: P1 for (1)+(2)** — a green job that did nothing is worse than a red one — **P2 for
(3)**, which is the guard that would have caught the four missing pages recorded on 2026-10-19.

## 4. Recorded measurement, not planned work: the steward's own tool error rate

Job `75996` today and the 2026-10-19 session agree on the shape: the steward's session posts more
tool errors than any other role. This run (`agents/steward/kit-cron-steward-2026-10-20`):
`toolCalls=6, toolErrors=3`, mostly `glab` calls answered
`403 Forbidden` by a Reporter-scoped PAT (pipeline-schedule variables, group variables) and two
`glab` invocations that needed `GITLAB_HOST` exported first. Not proposed as work here: the fix is
permission, not code, and the Reporter scope is deliberate. If it is picked up, the first step is
to count failures per tool name, not to widen the PAT.

## Files

- `.gitlab-ci.yml` — `kit:assert-secrets`, the shared `.ci.git_source_retry` base, `after_script`
  guards on `cleanup-projects` and `steward-review`, `needs` on both deploys.
- `scripts/assert-required-env.sh` (new) — names only, exits 1 on any missing ref.
- `scripts/remove-archived-projects.ts`, `scripts/cleanup-projects.ts` — non-zero exit on any
  failed deletion, `deleted=… failed=…` summary.
- `deploy.nix` — header comment pointing at the guard job. No value changes.
- Tests: `tests/ci-guards.test.ts` (new, parses `.gitlab-ci.yml` and asserts the guard/after_script
  wiring), plus the two script test files next to them.
- Docs: `AGENTS.md` § Package CI (one paragraph: a secret a deploy needs is proven present by a
  named job; a nightly job that deletes nothing is red).

## Acceptance

- [ ] Deleting a required ref from an MR's environment makes `kit:assert-secrets` red and names it,
      with no value in the trace.
- [ ] `deploy` does not run when `kit:assert-secrets` failed.
- [ ] A cleanup run where every deletion 403s is red and prints `failed=<m>`.
- [ ] A `steward-review` job whose session writes no page is red and names the missing path.
- [ ] A job whose `get_sources` exits 128 is retried up to twice before it is reported failed.
- [ ] `npm run lint`, `npm run check:types`, `npm test` stay green.

## Delivery shape

- **Size:** small-to-medium. One CI file, one new shell script, two exit codes, one comment.
- **Shape:** one `kit::task`. Splitting the guard job from the retry base would cost more review
  than it saves; they share a file and a test.
- **Order:** item 3(1)+(2) first (it is already red in production, just not reported), then item 1,
  then item 2's retry base. Item 3(3) may land last; nothing depends on it.

## Research

A pipeline must treat a job's exit as an observation, not a verdict: non-destructive validation
jobs that verify secret *retrieval* on every pipeline change are the recommended shape for catching
this class of drift ([CI CD Secrets Management Best Practices
2026](https://khimananda.com/blog/ci-cd-secrets-management-best-practices)). Missing environment
values are listed first among the causes of broken pipelines, with the fix being an explicit check
rather than a later failure ([CI/CD Pipeline Is Broken: How to Debug and Fix GitHub Actions,
Jenkins & ArgoCD Failures (2026)](https://devopsboys.com/blog/cicd-pipeline-debugging-guide-2026)).
Protected and scoped CI/CD variables are only available where the docs say they are, and a
maintainer-level reader can still be blind to schedule-scoped values
([GitLab CI/CD variables](https://docs.gitlab.com/ci/variables/)), while the schedule API's
variable endpoints are known to 403 for non-user tokens
([GitLab#385997](https://gitlab.com/gitlab-org/gitlab/-/work_items/385997)). The
`refs/pipelines/<id>` "couldn't find remote ref" failure is a long-standing shared-runner
condition rather than a repo fault ([GitLab#36123](https://gitlab.com/gitlab-org/gitlab/-/issues/36123),
[GitLab#593383](https://gitlab.com/gitlab-org/gitlab/-/work_items/593383)). Declarative,
version-controlled baselines beat manual provisioning for exactly this reason: the drift is
reported by the repo, not discovered by an outage
([Environment Sync, Secrets & CI Parity](https://www.local-environment-automation.com/environment-sync-secrets-ci-parity/)).

## Open questions for the human

1. Is `kit:assert-secrets` allowed to *read* the values it asserts, or should it stop at
   presence only? Presence is what this spec asks for; a format check would need the values in the
   job env, which is a different risk.
2. The 137 deletions need `GITLAB_CLEANUP_TOKEN` with Owner on `slopkit/dev-agency`. That is a
   human action; this spec only makes the failure loud.
3. For item 2, is a retry on `script_failure` acceptable on `deploy`, or do you want the retry
   scoped to `get_sources` by moving those jobs to a runner that reports fetch failures as
   `runner_system_failure`? The first is one YAML block; the second is runner config.
