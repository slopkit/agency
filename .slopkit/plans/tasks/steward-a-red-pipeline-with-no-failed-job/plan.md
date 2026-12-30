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

**Spec:** `.slopkit/specs/steward-a-red-pipeline-with-no-failed-job/SPEC.md`, user stories 1–4.
**Delivery shape:** medium · single-task — one pure judgement and its four readers must land in one merge, or a reader left behind keeps acting on the false red.

## Problem and evidence

Two merge request pipelines in the two weeks to 2026-12-29 finished `failed` while every job in each finished `success` (`!436` pipeline `23902`, `!417` pipeline `23981`). GitLab appends a commit status posted for an existing pipeline to that pipeline's external stage, and the agency posts its reviewer and tester verdicts as commit statuses (`agency/review`, `agency/test`), so a changes-requested verdict turns a green pipeline red. On `!436` the janitor spent a turn on a pipeline whose five jobs passed; on `!417` the developer got a pipeline-failure wake 31 seconds after the changes-requested wake that had already sent it the same work.

Three readers take the pipeline status at face value today: the pipeline-wake rule wakes the owning role on any `failed` event and counts leading failed pipelines toward the three-failure cap; the merge gate refuses `pipeline_not_green` when the newest non-skipped pipeline is not `success`; and the nightly default-branch report prints `last-red` for a failed pipeline. A changes-requested verdict check is therefore read as a real CI failure in all three, even though no job failed.

## In scope

- One shared judgement of a pipeline from its statuses: CI-failed when at least one job failed; not CI-failed when every job is `success` or `skipped`, or when the pipeline has no jobs at all; a commit status that is not a job (the verdict checks) does not make it CI-failed.
- A pipeline still running, pending or waiting keeps its current reading: neither CI-failed nor green, the merge gate keeps waiting, no failure wake fires.
- An unreadable job list, or a forge with no way to list a run's jobs, keeps the pipeline's current reading so a `failed` status stays CI-failed; a read that failed never hides a real red.
- The pipeline-failure wake judges the pipeline the event names: a `failed` event whose pipeline is not CI-failed wakes nobody.
- The consecutive-failure cap counts only leading pipelines that are CI-failed; a pipeline that is not CI-failed ends the leading run the way a success does.
- The merge gate reads the jobs of the newest pipeline when its status is `failed` and refuses `pipeline_not_green` only when that pipeline is CI-failed; a failed pipeline whose jobs all passed counts as green and the gate goes on to conflicts, draft and merge.
- The nightly default-branch report's `last-red` names a pipeline with a failed job: a failed pipeline with no failed job is skipped in favour of the next older failed pipeline that has one, and `last-red=none` when none does. An unreadable job list keeps today's line.

## Out of scope

- Changing the verdict checks, their names or their states; stopping them from being published.
- GitLab's choice to append a commit status to an existing pipeline, and the external pipelines that stay `pending` when a verdict precedes the pull request's pipeline.
- Any change to a pipeline with a real failed job.
- The nightly stalled-merge report and the nightly re-drive's `pipeline` stall reason, which read the newest pipeline status alone and are not reached by this false red.
- New state, configuration keys, CLI flags or surfaces.

## Risks and unknowns

- **A read failure could look like "no failed job".** The rule must distinguish "the jobs were read and none failed" from "the jobs could not be read", or a transient API error turns a real red green at the merge gate. The check is a gate case with an unreadable job list that still refuses `pipeline_not_green`, and a wake case that still wakes.
- **Two forges, two job listings.** The shared judgement is a rule over a pipeline and its job statuses; each forge's adapter must supply that list or signal that it is absent. A forge that cannot list a run's jobs keeps today's reading, so GitHub and GitLab cannot silently diverge. The check is a case for each of absent and unreadable listing.
- **The cap history is fetched before the decision.** Leading failures are currently counted from pipeline statuses alone. The judgement has to reach whichever pipeline list feeds the count, or a real failure behind a green-with-verdict build still counts. The check is a leading run `[failed(with failed job), failed(all jobs success), failed(with failed job)]` that counts one, not three, and an older real failure behind a non-CI-failed pipeline that is not counted.
- **The nightly report may read more pipelines than the decision does.** Skipping a red without a failed job means reading jobs per failed pipeline, newest first, until one has a failed job or the list ends. The check is three failed pipelines where the newest two have no failed job and the third does: `last-red` names the third; and where none does: `last-red=none`.
- **A pipeline event carries the pipeline, not its jobs.** The wake path must look up the event's pipeline's jobs before deciding; a lookup that fails or is unsupported falls back to waking, as today. The check is the relay dispatch test where no session is prompted for a verdict-only red and one is prompted for a red with a failed job.

## Dependencies

None. The wake rule, cap, merge gate and nightly report all live on `main`; nothing else in flight touches their seam.

## Approach

Put the judgement in one rule that takes a pipeline and its job statuses and answers failed / not failed / undefined (unreadable or unsupported). Every reader asks that rule rather than inspecting statuses itself; the forge adapter is the only place that turns a pipeline into a status list, so "no jobs", "jobs all passed" and "could not read" stay distinct. The merge gate and the nightly report call the rule when a pipeline's status is `failed`; the wake path resolves the event pipeline's jobs before deciding, and the pipeline list feeding the cap classifies each leading entry with the same rule. Rejected: filtering verdict commit statuses by name, because the pipeline's job set is what distinguishes a CI failure from an external check; and treating a no-job pipeline as a failure, because a skipped-only pipeline never failed.

## Acceptance criteria

- Given a merge request whose newest pipeline is `failed` because a changes-requested verdict was appended to a run whose jobs all succeeded, when the merge gate checks the merge request, then it does not refuse `pipeline_not_green` and proceeds to conflicts, draft and merge.
- Given the same pipeline, when the relay handles the `failed` pipeline event, then no failure wake is decided and no session is prompted.
- Given the same pipeline at the head of an MR's history with an older real failure behind it, when the consecutive-failure cap is evaluated, then the false red ends the leading run and the older real failure does not count toward the cap.
- Given a failed pipeline with an unreadable job list, or on a forge that cannot list a run's jobs, when the merge gate, wake rule or cap reads it, then the pipeline keeps today's failed reading: the gate refuses `pipeline_not_green`, the wake fires, and the cap counts it.
- Given a pipeline with at least one failed job, when any of the four readers evaluates it, then the behaviour is unchanged.
- Given a pipeline with no jobs, or whose jobs were all `success` or `skipped`, when judged, then it is not CI-failed.
- Given a pipeline still running, pending or waiting, then it is neither CI-failed nor green: the merge gate keeps waiting and no failure wake fires.
- Given the nightly default-branch report sees a failed pipeline whose jobs all succeeded, when it prints `last-red`, then it skips to the next older failed pipeline that has a failed job and names that pipeline and its failed job; when no failed pipeline has one, it prints `last-red=none`.
- Given the nightly report finds an unreadable job list on a failed pipeline, then its `last-red` line keeps today's reading for that pipeline.
- The verdict checks keep their names and states, including `failed` on changes requested.

## Proof

- The judgement's pure rule is tested directly for the five shapes: a failed job, a failed check with all jobs `success`, a pipeline with no jobs, an unreadable job list and an absent job list; the last two keep the failed reading.
- The pipeline-wake decision table gains the verdict-only red row, and the relay dispatch test shows no session prompted for it, beside the existing failed-job wake.
- The merge gate tests on its fake forge show a merge request whose newest pipeline is `failed` with every job `success` merging instead of refusing `pipeline_not_green`, and an unreadable job list still refusing.
- The cap tests read the same judgement: a non-CI-failed pipeline ends the leading run instead of adding to it.
- The nightly report's fake reads show the newest failed pipeline with every job `success` skipped for an older failed pipeline with a failed job, `last-red=none` when none has one, and the unreadable-list line unchanged.
- `npm test`, `npm run check:types` and `npm run lint` pass on the branch, with output in the MR body.

## Open decisions

None.
