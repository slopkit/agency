---
title: A red pipeline with no failed job is not a CI failure
status: "status::draft"
kind: task
spec: steward-a-red-pipeline-with-no-failed-job
source_mr_iid: 453
split_from_mr_iid: 453
mr_iid: 467
---
# A red pipeline with no failed job is not a CI failure

**Outcome:** a merge request pipeline whose jobs all succeeded is treated as green by the wake rule, the consecutive-failure cap, the merge gate and the nightly default-branch report, even when a reviewer or tester verdict appended a failed commit status to it; a pipeline with a failed job keeps every reading it has today.

**Spec:** `.slopkit/specs/steward-a-red-pipeline-with-no-failed-job/SPEC.md`, user stories 1 to 4.
**Delivery shape:** medium · single-task. One pure judgement and its four readers must land in one merge, or a reader left behind keeps acting on the false red.

## Problem and evidence

Two merge request pipelines in the two weeks to 2026-12-29 finished `failed` while every job in each finished `success` (`!436` pipeline `23902`, `!417` pipeline `23981`). GitLab appends a commit status posted for an existing pipeline to that pipeline's external stage, and the agency posts its reviewer and tester verdicts as commit statuses (`agency/review`, `agency/test`), so a changes-requested verdict turns a green pipeline red. On `!436` the janitor spent a turn on a pipeline whose five jobs passed; on `!417` the developer got a pipeline-failure wake 31 seconds after the changes-requested wake that had already sent it the same work.

Four readers act on a failed pipeline status today:

- The relay's pipeline-failure wake (`src/relay/pipeline-wake.ts`) wakes the owning role on any `failed` event and counts leading failed pipelines toward the three-failure cap. Its decision input is statuses alone, and the relay's injected pipeline list returns only `{id, status}`, while the event carries the run's id.
- The merge gate (`src/tools/core/gitlab-actions.ts`) refuses `pipeline_not_green` when the newest non-skipped pipeline is not `success`.
- The nightly default-branch report (`scripts/report-default-branch.ts`) reads the newest failed push pipeline's jobs, but when no job failed it prints `last-red=<id> unknown (no failed job in the pipeline)` rather than looking older, and it asks GitLab for only five failed pipelines.
- A changes-requested verdict check is therefore read as a real CI failure wherever its status is consulted.

## In scope

- One shared judgement of a `failed` pipeline from its job statuses: CI-failed when at least one job failed; not CI-failed when the list was read and every job is `success` or `skipped`, or when the pipeline has no jobs at all. A commit status that is not a job (the verdict checks) does not make it CI-failed; an unreadable job list, or a forge with no way to list a run's jobs, answers unknown and keeps the pipeline's current reading.
- A pipeline still running, pending or waiting keeps its current reading: neither CI-failed nor green, the merge gate keeps refusing `pipeline_not_green`, and no failure wake fires.
- The pipeline-failure wake judges the run the event names by its run id: a `failed` event whose pipeline is not CI-failed wakes nobody; an unknown judgement keeps today's wake.
- The consecutive-failure cap counts only leading failed pipelines judged CI-failed; a pipeline that is not CI-failed ends the leading run the way a success does, so an older real failure behind it does not count. An unknown judgement counts as failed, as today.
- The merge gate judges the newest non-skipped pipeline when its status is `failed`: a CI-failed or unknown judgement refuses `pipeline_not_green`; a not-CI-failed judgement counts as green and the gate goes on to conflicts, draft and merge. Other statuses keep their current reading.
- The nightly default-branch report's `last-red` names the newest failed push pipeline with a failed job. It skips failed push pipelines whose job list was read and had no failed job, walking past today's five-pipeline page until it finds one with a failed job or reaches the end of the history (`last-red=none`). An unreadable job list stops the walk and keeps today's `unknown` line for that pipeline.
- The relay's pipeline log records `wake=false` with a reason naming the absent failed job when a verdict-only failure is suppressed.

## Out of scope

- Changing the verdict checks, their names or their states; stopping them from being published; or hiding the failed verdict on the GitLab merge request page.
- GitLab's choice to append a commit status to an existing pipeline, and the external pipelines that stay `pending` when a verdict precedes the pull request's pipeline.
- Any change to a pipeline with a real failed job.
- Adding a GitHub job listing. The GitHub adapter has no way to list a run's jobs today and keeps today's failed reading.
- The nightly stalled-merge report and the nightly re-drive's `pipeline` stall reason, which read the newest pipeline status alone and are not reached by this false red.
- New state, configuration keys, CLI flags or surfaces.

## Risks and unknowns

- **A read failure could look like "no failed job".** The judgement must tell a read empty or success-only job list from a list that could not be read, including a failed later page of GitLab's paginated job read. The check is a case for each reader where the job read fails (error, non-2xx, partial page) or the forge has no job listing; every one keeps today's failed reading: the gate refuses `pipeline_not_green`, the wake fires, the cap counts, and the report prints today's `unknown` line. Fallback: unknown always keeps today's reading.
- **The wake path has an event run id, not a pipeline row with jobs.** The relay's injected pipeline list currently returns only `{id, status}`, so judging the event's run and each leading run in the cap needs a job read by run id through the forge contract. GitHub cannot supply one and stays unknown. The check is a relay dispatch case with a verdict-only `failed` event prompting nobody, one with a failed job prompting once, one where the job read fails prompting once, and a merge gate case on a forge without job listing still refusing. Fallback: an absent or failed read is unknown.
- **The cap history is fetched before the decision.** Leading failures are counted from statuses alone today. The check is newest-first `[failed with a failed job, failed with all jobs success, failed with a failed job]` counting one, a clean failed pipeline at the head counting zero with a real failure behind it, and an unreadable list still counting as failed. Fallback: none; the rule states the ordering.
- **Skipping reds in the nightly report can exhaust the five-pipeline page.** If the newest five failed push pipelines all have no failed job, stopping there would print `last-red=none` while a real red is older. The check is six failed pipelines with the newest five clean and the sixth holding a failed job; the report names the sixth. Fallback: page through the failed push pipelines until a failed job is found, an unreadable list stops the walk, or the history ends.
- **An unreadable job list in the nightly report must stop the skip, not be skipped.** Skipping past an unreadable list could hide a real red behind it. The check is a clean newest red, an unreadable second red, and a third red with a failed job; the report prints today's `unknown` line for the second and stops. Fallback: today's line for the unreadable pipeline.

## Dependencies

None. The GitLab client already lists a pipeline's jobs with pagination, so the GitLab adapters can supply the job statuses without a new endpoint. GitHub's adapter has no job listing today and keeps today's reading.

## Approach

Put the judgement in one rule over the job statuses of a `failed` pipeline, answering CI-failed, not CI-failed, or unknown. The forge adapter is the only place that turns a run into a job status list, keeping "no jobs" and "jobs all passed" distinct from "could not read" and "this forge cannot list jobs". Every reader asks that rule; none inspects job statuses itself. Each reader keeps its existing branch for non-`failed` statuses, so a running, pending or waiting pipeline never becomes green through this rule.

The relay event carries the run's id, and the injected pipeline list carries only statuses. The relay's reader contract gains a job read keyed by run id so the wake judges the event's run and the cap classifies each leading failed run with the same judgement. The merge gate reads the newest failed run's jobs through the forge contract. The nightly report walks failed push pipelines newest first, reading each one's jobs until it finds a failed job, meets an unreadable list, or reaches the end of the list.

Rejected: filtering commit statuses by name, because the verdict names are not the only possible external check and a later check would reopen the bug; treating a no-job pipeline as a failure, because a skipped-only pipeline never failed; and changing or omitting the verdict checks, because repositories require them.

## Acceptance criteria

- Given a merge request whose newest non-skipped pipeline is `failed` because a verdict check was appended to a run whose jobs all succeeded, or were all skipped, or because the pipeline has no jobs, when the merge gate checks the merge request, then it does not refuse `pipeline_not_green` and continues to conflicts, draft and merge.
- Given the same pipeline, when the relay handles its `failed` event, then no failure wake is decided and no session is prompted, even when older pipelines on the merge request failed. The relay's pipeline log records `wake=false` with a reason naming the absent failed job.
- Given newest-first failed pipelines whose first is a real failure, whose second has all jobs succeeded, and whose third is a real failure, when the consecutive-failure cap is evaluated, then it counts one. Given a clean failed pipeline at the head with a real failure behind it, the cap counts zero: the clean pipeline ends the leading run and the older failure does not count.
- Given a failed pipeline with an unreadable job list, or on a forge that cannot list a run's jobs, when the merge gate, wake rule or cap reads it, then the pipeline keeps today's failed reading: the gate refuses `pipeline_not_green`, the wake fires, and the cap counts it.
- Given a failed pipeline with at least one failed job, when any of the four readers evaluates it, then the behaviour is unchanged: the gate refuses `pipeline_not_green`, the wake fires, the cap counts it, and the report names the pipeline and its failed job.
- Given a pipeline still running, pending or waiting, then the merge gate keeps refusing `pipeline_not_green` and no failure wake fires.
- Given the nightly default-branch report sees the newest failed push pipeline with all jobs succeeded and an older failed push pipeline with a failed job, when it prints `last-red`, then it skips the clean pipeline and names the older pipeline and its failed job. Given the newest two are clean and the third has a failed job, it names the third. Given no failed push pipeline in the history has a failed job, it prints `last-red=none`. Given the newest five are clean and the sixth older has a failed job, it names the sixth.
- Given the nightly report meets a failed push pipeline whose job list cannot be read, including after skipping clean failed pipelines, then it prints today's `last-red=<id> unknown (<reason>)` line for that pipeline and stops looking further.
- The reviewer and tester verdict checks keep their names and states, including `failed` on changes requested.

## Proof

- Tests of the shared judgement cover a failed job, a failed pipeline with every job `success`, every job `skipped`, no jobs, an unreadable job read and an absent job listing; the last two answer unknown and keep the failed reading.
- The wake decision table covers the verdict-only failed row (no wake), an unknown judgement still waking, an event run id that differs from the head of the pipeline list (judges the event's run), and the cap orderings above.
- Relay dispatch tests show no session prompted for a verdict-only `failed` event, one prompted for a failed job, and one prompted when the job read fails, with the verdict-only log reason.
- Merge gate tests on the fake forge show a newest `failed` pipeline whose every job is `success` reaching the next gate instead of `pipeline_not_green`; a failed job, an unreadable job list and a forge without job listing still refusing; a no-jobs failed pipeline counting as green; and a running pipeline still refusing.
- Nightly report tests on the fake reads show the newest clean failed pipeline skipped for an older real red, two clean skipped for the third, no real red yielding `last-red=none`, six failed pipelines with the newest five clean naming the sixth, and an unreadable job list, on the newest red or after skipped clean reds, printing today's unknown line for that pipeline.
- The existing verdict-check tests pass unchanged.
- `docs/checks.md` names the shared judgement in its one-home table.
- `npm test`, `npm run check:types` and `npm run lint` pass on the branch, with output in the MR body.

## Open decisions

None.
