---
title: A red pipeline with no failed job is not a CI failure
kind: spec
mr_iid: 453
---
# A red pipeline with no failed job is not a CI failure

Steward review, 2026-12-29 (pipeline `24267`, push started 02:09:05Z, sha `40f96b0a`). That
pipeline has no `stalled-merges` or `cleanup-projects` job: it is a `push` pipeline and those two
live in the 02:03 schedule `24265` (sha `cd29380b`), which was read first. Jobs are at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

## Problem Statement

On 2026-12-28 two merge request pipelines finished `failed` although every job in each of them
finished `success`, and the only failed thing on either commit was the reviewer's own
changes-requested verdict. Both times the relay received a `failed` pipeline event and had an agent
work a red that did not exist.

MR `!436`, head `9373e8b9`, pipeline `23902`:

- its five jobs (`agent-docs`, `merge-request-meta`, `protector-check`, `test-node`,
  `kit-publish-dry-run`) all finished `success`, the last at 06:37:26;
- the commit's statuses also hold `agency/review` with state `failed` at 06:30:03.510, description
  "The reviewer requested changes";
- the pipeline is `failed`, finished 06:37:29. Two seconds after the last job passed;
- at 06:44:11 `bot-janitor` posted on the merge request: "No code fix was needed: the red pipeline
  #23902 ran the superseded commit 9373e8b9, and all five of its jobs actually finished `success`
  (GitLab marked the pipeline failed 2 s after the last job, no failed job or bridge is
  reported)". The janitor spent a turn on it because the pipeline-failure wake named it.

MR `!417`, head `3d3407e1`, pipeline `23981`:

- its three jobs (`agent-docs`, `merge-request-meta`, `protector-check`) all finished `success` at
  09:58:18, and the relay received pipeline `23981` as `success` at 09:58:27 (hook event `107146`);
- at 10:00:27.294 the reviewer posted `agency/review` as `failed` ("The reviewer requested
  changes"), and at 10:00:28 set `status::changes-requested`;
- the pipeline then became `failed` (finished 10:00:46) and the relay received pipeline `23981` as
  `failed` at 10:00:59 (hook event `107154`). The commit's statuses for `3d3407e1` are the three
  successful jobs, `agency/review` `pending` at 09:55:42, and `agency/review` `failed` at 10:00:27;
- `status::changes-requested` is a waiting status, so that `failed` event is a pipeline-failure
  wake to the developer 31 seconds after the reviewer's changes-requested wake already sent it the
  same work.

These are the only two `failed` merge request pipelines in the two weeks to 2026-12-29, and both
are of this kind. The cause is GitLab's documented behaviour: a commit status posted for a SHA
that already has a pipeline is appended to that pipeline, in an external stage
([GitLab Docs, External commit statuses](https://docs.gitlab.com/ci/ci_cd_for_external_repos/external_commit_statuses/);
[Commits API](https://docs.gitlab.com/api/commits/)). The agency posts its reviewer and tester
verdicts as commit statuses (`agency/review`, `agency/test`), so a changes-requested verdict turns
the merge request's own pipeline red even when the build is green.

Three readers act on a `failed` pipeline status without asking whether any job failed:

- the relay's pipeline-failure wake sends the owning role to "fix" a pipeline that has no failing
  job ([`pipeline-wake.ts`](../../../src/relay/pipeline-wake.ts));
- the consecutive-failure cap counts leading `failed` pipelines toward
  `MAX_CONSECUTIVE_CI_FAILURES = 3` ([`mr-history.ts`](../../../src/gitlab/mr-history.ts)),
  after which the role asks a person about a CI failure that never happened;
- the merge gate refuses `pipeline_not_green` when the newest non-skipped pipeline of the merge
  request is not `success`, and a failed verdict check is that pipeline's status.

## Solution

A pipeline is judged by its jobs. When the only failed thing in a pipeline is a reviewer or tester
verdict posted as a commit status, with no failed job behind it, the fleet treats the pipeline as
not CI-failed: no failure wake, no count toward the cap, no `pipeline_not_green` refusal, and no
`last-red` in the nightly report. The verdict checks stay as they are, failed on changes requested,
because repositories require them.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one pure rule and its four readers land in one merge — the wake, the cap, the
  merge gate and the nightly default-branch report — because a reader left out keeps acting
  on the false red. No new state, no new surface, no configuration.

## User Stories

1. As an agent working a merge request, I want no CI-failure wake when the only failed item in my
   pipeline is the reviewer's changes-requested verdict, so I do not spend a turn on a build that
   passed.
2. As the role that merges a merge request, I want the merge gate to accept a pipeline whose jobs
   all passed, so a green tree is not refused with `pipeline_not_green` because of a verdict
   check.
3. As a person who receives the escalation at the consecutive-failure cap, I want changes-requested
   verdicts not to count as failed CI, so I am not asked about a failure whose jobs all passed.
4. As the person reading the nightly report, I want a red pipeline named only with the job that
   failed, so a red with no failed job is not reported as a CI failure.

## Implementation Decisions

- A pipeline is CI-failed when at least one of its jobs failed. A commit status that is not a job
  (the reviewer's and tester's verdict checks) does not make it CI-failed. A pipeline with no jobs
  at all, or whose jobs were all `success` or `skipped`, is not CI-failed.
- The judgement is one rule shared by the pipeline-failure wake, the consecutive-failure cap, the
  merge gate's newest-pipeline check and the nightly default-branch report.
- A pipeline that is still running, pending or waiting is not green and keeps its current reading:
  it is neither CI-failed nor green, the merge gate keeps waiting, and no failure wake fires.
- When the pipeline's jobs cannot be read, or a forge has no way to list a run's jobs, the
  pipeline keeps its current reading and a `failed` status stays CI-failed. A read that failed
  must not hide a real red.
- The wake judges the pipeline the event names: a `failed` event whose pipeline is not CI-failed
  wakes nobody.
- The consecutive-failure cap counts only leading pipelines that are CI-failed. A pipeline that
  is not CI-failed ends the leading run the same way a success does, so an older real failure
  behind a green build is not counted.
- The merge gate reads the jobs of the newest pipeline when its status is `failed` and refuses
  `pipeline_not_green` only when that pipeline is CI-failed. A failed pipeline whose jobs all
  passed counts as green, and the gate goes on to conflicts, draft and merge.
- The nightly default-branch report's `last-red` names a pipeline with a failed job. A failed
  pipeline with no failed job is skipped for the next older failed pipeline that has one, and
  `last-red=none` when none does. An unreadable job list keeps today's line.
- The reviewer's and tester's verdict checks keep their current states and names. The external
  pipelines GitLab creates when a verdict arrives before any pipeline exist stay as they are.

## Testing Decisions

- The judgement is a pure rule over a pipeline and its job statuses, tested directly with the three
  shapes observed here: a failed job, a failed check with all jobs `success`, and a pipeline with no
  jobs; plus an unreadable and an absent job list, which keep the failed reading.
- The pipeline-wake rule keeps its existing pure seam: a failed event for a pipeline with no
  failed job decides no wake, and the relay's dispatch test shows no session is prompted for it.
- The merge gate's existing fake-forge seam is the place to show that a merge request whose newest
  pipeline is `failed` with every job `success` merges instead of refusing
  `pipeline_not_green`, and that an unreadable job list still refuses.
- The cap count is tested alongside the wake rule, since both read the same judgement: a pipeline
  with no failed job in the leading run ends the count instead of adding to it.
- The nightly report's existing fake reads show the newest failed pipeline with every job `success`
  skipped for an older failed pipeline that has a failed job, and `last-red=none` when no failed
  pipeline has one.

## Out of Scope

- Changing the verdict checks or stopping them from being published.
- GitLab's choice to append a commit status to an existing pipeline, and the `external` pipelines
  that stay `pending` when a verdict is posted before the merge request's pipeline is created.
- The `test-integration-main` failure in pipeline `23953` and any other CI failure that has a real
  failed job.
- The open `human::question` on `slopkit/roast!48` and the other open questions from earlier
  reviews.
- The nightly stalled-merge report and nightly re-drive's `pipeline` stall reason: they read the
  newest pipeline status alone, and a merge request at an approval status carries no failed
  verdict check, so this false red does not put a merge request there.

## Further Notes

- The alternative — posting the verdict with an explicit `pipeline_id` — does not separate the
  check from the pipeline: GitLab still records the check in that pipeline and its status still
  reflects a failed check. Not posting a failed verdict would break every repository that requires
  `agency/review` or `agency/test` to merge.
- Anthropic's *Building effective agents* notes that an agent needs "ground truth" from the
  environment at each step to assess its progress; a false red build is noise fed back into that
  loop. See `RESEARCH.md` beside this file for the passages and sources.
- Removing a verdict from the pipeline's status leaves the GitLab merge request page showing the
  pipeline as red. That display is GitLab's and is accepted here; what changes is what the fleet
  acts on.
