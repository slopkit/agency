---
title: A daily lane owns its schedules, and a handoff outlasts a rollout
status: "status::draft"
kind: task
spec: steward-the-morning-that-deployed-for-nothing
source_mr_iid: 221
split_from_mr_iid: 221
mr_iid: 224
---
# A daily lane owns its schedules, and a handoff outlasts a rollout

**Outcome:** a morning schedule that has no work in it is gone instead of deploying production, a reconcile run leaves exactly the schedules its lane owns, and a nightly handoff survives a runtime rollout — or fails as a named refusal the pipeline retries once and then reports.
**Spec:** `.slopkit/specs/steward-the-morning-that-deployed-for-nothing/SPEC.md`.

## Problem and evidence

Two faults in the maintenance lane, both visible in pipeline `17582`'s neighbours.

**A schedule with no job in it deploys production.** `slopkit/agency` carries two schedules on minute 07:03: `id=18 Daily janitor survey (kit:janitor-survey)` with an empty variable list, created by an older bootstrap, and `id=20 Daily janitor review (kit:janitor-review)` with `KIT_RUN_JANITOR=1`. Pipelines `17224` (11-12 07:03) and `17426` (11-13 07:03) ran `[deploy, wait]` and nothing else, so `relay.slopkit.dev` was rolled out on an unchanged commit one minute before the pipeline that does the real work rolled it again. On 11-12 the janitor session was even dispatched at 07:04:09, between the two rollouts. The survey job cannot run on a schedule at all — its rules admit only a default-branch, non-schedule pipeline — so the row can never do the work its description promises.

Reconciliation cannot see it. `scripts/pipeline-schedule.ts` identifies its own row by exact description, so "Daily janitor survey (kit:janitor-survey)" is simply not "Daily janitor review (kit:janitor-review)" and is never a duplicate; the row carries no variables, so nothing about it states which lane it belongs to; and the list endpoint returns descriptions without variables, so a variable-keyed rule would need a detail read per schedule and still would not decide anything from the empty list.

**A handoff gave up 40 seconds into a 14-minute outage.** `17439` (`steward-review`) and `17440` (`kit:janitor-review`) started at 07:19:51 and 07:19:59 and both died the same way: `getByName` attempt 1/3 `503`, attempt 2/3 `503`, then `RuntimeHttpError: GET session … failed: 503 no available server` and `ERROR: Job failed: exit status 1` at 07:28:07 / 07:29:31. The runtime came back at 07:29:33, when rig's next scheduled deploy proved fresh. `src/runtime/dispatch-retry.ts` allows three calls with 10 s and 30 s waits, the pipeline declares no retry, and every failure leaves through `exit 1` — so a credential refusal and a missing endpoint look identical and neither reaches a person with the right meaning.

## In scope

- One catalog of the daily jobs this project runs on a schedule, and each lane's schedule config naming its own description, cron and job names.
- Attribution of a schedule by the job name inside its description: the exact description is the lane's row; another description naming one of this lane's jobs is a leftover and is deleted with a line naming its id, description, job and gate variable (or `gate=none`); a description naming another lane's job is untouched; a description naming a `kit:` job no lane owns fails the reconcile, naming the id; a description naming no `kit:` job is untouched and silent.
- The catalog checked against the CI config it describes, so a renamed or missing scheduled job is a failing test rather than a lane that quietly stops owning its row.
- The live leftovers in this lane removed as part of this change, once, by running the reconcile job after merge — its own output line is the record.
- A dispatch budget that brackets a rollout: six calls, waits of 10, 30, 60, 120 and 180 seconds each jittered uniformly within its upper half, so the total wait lands between 3:20 and 6:40 and averages about five minutes.
- A failure the handoff can name: refused (`401`, `403`, `404`, any answer about the request itself) versus unconfirmed (the read-back found no working session, or an error carried no status at all).
- Exit `75` (`EX_TEMPFAIL`) for an unconfirmed handoff, `1` for a refusal, and the three daily jobs retrying exit `75` twice through `retry: exit_codes`, with no `when` list on those jobs.
- An unconfirmed handoff where a working session does exist stays a result, not an error.

## Out of scope

- `publish-agents` dying past the 4 MB log cap with no verdict (specified in `!208`, never split).
- `kit:check-agent-access`, which has never run.
- The integration suite's 900 s waits on live agents.
- Rig's scheduled `deploy` reporting green while nothing served, and its failing `wait` — that belongs to `slopkit/rig`.
- Making the survey runnable from a schedule; the fix here is to stop pretending one exists.
- The two-schedules-a-night question, still open with the human.

## Risks and unknowns

- Jitter makes the retry series untestable by equality. The check that exposes it: an assertion on the injected sleeps that fails if any wait is outside its bounds or the series length changes. Fallback: inject the source of randomness so a test can pin exact values while production stays jittered.
- `retry: exit_codes` and `retry: when` cannot coexist; a job that keeps a `when` list silently loses the new retry. The check is a CI-config test over each daily job's own block, asserting `exit_codes` and the absence of `when`.
- The catalog can drift from the template that child projects include — a job renamed in `templates/gitlab-ci/agentic.yml` but not in the catalog, or the reverse. The check is a test that reads the template's scheduled jobs. Scheduling inside `slopkit/agency`'s own config (`steward-review`, the maintenance jobs) is not a lane this reconcile owns, and their descriptions name no `kit:` job, so they stay untouched — the test says so explicitly rather than leaving it implied.
- Deleting the leftover depends on someone running the reconcile job. If that run is skipped, the morning keeps deploying for nothing and the change has not landed. The proof is the run's output, not the merge.
- A retried attempt may add a second turn to a session that is already working. Accepted in the spec: the attempt's first action is the same read, and a working session gets a queued turn rather than a second dispatch.

## Dependencies

None. Both halves are independent of each other and of any other open work in the lane.

## Approach

Ownership lives in one catalog beside the existing schedule helper: description, cron, gate variable and the job names that lane owns, with each `ensure-*-schedule` script naming only its own facts. Attribution is a pure function over the list endpoint's shape — id and description — plus the catalog, so it can be tested without HTTP and reconciled in one list call per lane. A reconcile that meets an unattributable `kit:` row exits non-zero naming the id: a red is how a leftover reaches a person.

On the dispatch side the retry keeps its injected sleep and gains the longer series with jitter computed where the delay is chosen. The unconfirmed error gains the distinction the CLI needs — refused versus unconfirmed-and-lost — and one small function maps a dispatch error to the process exit code, so the three CLIs share it instead of each deciding. The jobs then declare `retry: exit_codes: [75]`.

Rejected: keying ownership on the gate variable. It reads tidier, it needs a detail read per schedule, and it would have left the row that caused this untouched.

Rejected: extending the budget to cover the whole fourteen-minute outage. Fourteen minutes is not a rollout; the pipeline retry and the exit code cover what a rollout does not.

## Acceptance criteria

- A reconcile run on a lane whose row carries the exact description and gate variable leaves one schedule and reports it present.
- A reconcile run that meets a second row describing one of its own jobs but with a different description deletes it and prints a line naming the id, the description, the job and the gate variable, or `gate=none` when the row has none.
- A reconcile run that meets a row naming another lane's job changes nothing and says nothing about it.
- A reconcile run that meets a row naming a `kit:` job no lane owns fails, naming the schedule id.
- A reconcile run that meets a row naming no `kit:` job leaves it in place and does not fail.
- After the post-merge reconcile run, the 07:03 janitor schedule that ran `[deploy, wait]` no longer exists, and the run's output line is the record of the deletion.
- A scheduled handoff that meets a runtime rollout keeps asking for about five minutes before it gives up, instead of about forty seconds.
- A handoff whose session read never answered, or whose read-back found no session, exits `75`.
- A handoff answered `401`, `403` or `404` exits `1`, is not retried by the pipeline, and says the runtime refused the request.
- A handoff whose prompt or create threw but whose session reads back working is reported as a result, not a failure.
- A daily job whose handoff exits `75` is retried by the pipeline, twice at most, and the retried attempt finds the earlier attempt's session instead of creating a second one.
- The three daily jobs (janitor review, guardian review, refresh webhooks) carry the exit-code retry, and none of them carries a `when` retry list.

## Proof

- `npm test` — new cases over the attribution function: owned row kept, leftover in the same lane deleted, empty-variable leftover attributed by name, another lane's job untouched, unowned `kit:` name failing, non-`kit:` row silent. The input is the list endpoint's shape, as production reads it.
- `npm test` — a catalog test that every job the CI template runs on a schedule appears in exactly one lane, and that each daily job's block carries `exit_codes` and no `when`.
- `npm test` — the retry series: the delays asked for, the cap, every jittered wait inside its bounds, and the total inside 3:20–6:40. The existing injected `sleep` is the seam, so this runs without waiting.
- `npm test` — the error-to-exit-code mapping over refused, verified, unconfirmed-and-lost, and no-answer.
- The post-merge `kit:ensure-janitor-schedule` run on `main`, quoted from its job log: a `deleted leftover janitor schedule id=18 …` line (or the actual id, if it differs) and the present line for the lane's own row. A follow-up list of the project's pipeline schedules showing no 07:03 survey row.
- The next daily job that meets a failing runtime shows `retry 75` on the job view: attempt 1 with exit `75` and the pipeline's automatic retry. If the runtime is healthy, the log line from a deliberately stopped runtime is the fallback evidence, quoted with its pipeline id.

## Open decisions

None blocking. The spec's open question — whether the two 07:03 schedules were ever meant to exist — does not change this work: the leftover cannot run its job on a schedule, so deleting it is correct either way.
