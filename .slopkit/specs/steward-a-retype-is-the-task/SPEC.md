---
title: A retyped spec is the task MR, and a timed-out nightly read is retried
kind: spec
mr_iid: 485
---
# A retyped spec is the task MR, and a timed-out nightly read is retried

Steward review, 2026-12-31. Pipeline `25859` (push, started 13:28:33Z, sha `da884c98`) is a `push`
pipeline and carries no `stalled-merges` or `cleanup-projects` job. Those ran in the 02:03 schedule
`25548` (sha `0a0ac358`), which failed; that pipeline was read first. Jobs are at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

## Problem Statement

Two things went wrong on the last day of the year: the integration suite failed on the delivery
shape the scaffolder is now told to use, and one slow GitLab answer lost a night's report.

### 1. The integration harness waits 900 seconds for a split merge request the scaffolder no longer opens

`test-integration-main` failed five times on `main` today. Three of those five are one cause.

| pipeline | job | ran | project | what the scaffolder did | how the job ended |
| --- | --- | --- | --- | --- | --- |
| `25580` (03:38:49Z, `49178ddc`) | `142440` | 03:53 | 1155 | retyped the spec MR to `kit::task` at 03:55:21 | `scaffolder split MR timed out after 900000ms`, 04:13:27, 1224 s |
| `25742` (10:13:24Z, `01c6ba54`) | `143994` | 11:22 | 1160 | retyped at 11:41:55, after the harness had merged the spec MR | `scaffolder split MR timed out after 900000ms`, 11:55:09, 1981 s |
| `25744` (10:15:08Z, `51eb619f`) | `144690` | 12:32 | 1162 | retyped the spec MR to `kit::task` at 12:48:31 | `merge !1 timed out (state=opened)`, 12:56:49, 1493 s |

The three jobs spent 4,698 seconds of CI. Pipelines `25742` and `25744` stayed red; `25580`
passed on a second run of the job (`142467`) that happened to take the split path.

The demo spec the harness writes for itself is one file with one line:
[`hello.txt` containing `hello`](../../../tests/workflow.integration.ts), followed by "Keep this
spec to a single task." The scaffolding skill sizes that as **Tiny** and requires the in-place
retype: "Retype this MR to `kit::task` with `mr_retype` — no spec merge, no split, no second MR"
([`src/skills/scaffolding/SKILL.md`](../../../src/skills/scaffolding/SKILL.md)). The scaffolder
obeyed in three of today's six runs; the other three it split, and the same fixture produced both
outcomes within hours.

The harness only handles the split path. Step `[7c]` approves the spec MR to `status::ready`, `[7d]`
merges it, and `[8]` waits up to 900 seconds for an *opened* merge request other than the spec MR
that carries `kit::task` or `kit::epic` (`pickSplitChildMr` excludes the spec MR itself). A retyped
MR is the spec MR, so nothing ever appears there. In project 1162 the scaffolder retyped at 12:48:31
and the planner, developer and tester then worked `!1` to `status::deploy-approved`; the job had
already recorded `✗ Spec MR approved to status::ready (kit::task,status::draft)` at 12:46:17 and
failed at the merge step.

The harness also acts on the scaffolder's first turn rather than its handoff. In project 1160 the
wait at `[7]` ended at 11:36:26 on the line `no evidence source for agency-1160-1-scaffolder;
treating as worked`; the harness approved the spec at 11:37:29 and merged it at 11:39:57, and the
scaffolder posted the retype note at 11:41:55, two minutes after the merge request it needed to
retype had been merged.

### 2. One 30-second GitLab read timeout loses the night's report and reds the 02:03 schedule

Four jobs of the 02:03 maintenance schedule died on a GitLab read timeout in the last seven days:

| date and time | job | trace line | what was lost |
| --- | --- | --- | --- |
| 12-25 02:06:31Z | `stalled-merges` `116494` | `The operation was aborted due to timeout` | the night's stall report and issue update |
| 12-25 02:06:16Z | `webhook-deliveries` `116496` | `report-webhook-deliveries: could not list slopkit: The operation was aborted due to timeout` | the whole report |
| 12-26 02:09:03Z | `stalled-merges` `119308` | `The operation was aborted due to timeout`, after the report printed at 02:08:09 | the re-drive and its ledger write |
| 12-31 02:05:05Z | `webhook-deliveries` `142154` | `report-webhook-deliveries: could not list slopkit: The operation was aborted due to timeout` | the whole report; schedule `25548` red with six green jobs |

Each GitLab request gets one attempt with a 30-second budget
([`src/gitlab/http.ts`](../../../src/gitlab/http.ts), `GITLAB_REQUEST_TIMEOUT_MS = 30_000`). The same
`webhook-deliveries` job read 158 projects in 150 seconds the night before (job `136255`) and
passed. The seven jobs of the 02:03 schedule start within a minute of each other and read the same
GitLab, so a slow answer at that hour is ordinary. A red schedule is the only signal that a read
never came back, and it arrives by losing the report the night exists to produce.

## Solution

The integration harness follows the scaffolder's retype: a spec merge request that the scaffolder
turned into a `kit::task` or `kit::epic` is that work item, and the run continues on the same merge
request instead of merging a spec and waiting for a second one. The harness also decides only after
the scaffolder has handed off, not when its session has opened.

A nightly report retries a GitLab read that timed out or answered a transient failure before it
fails, so one slow answer at 02:03 costs seconds instead of the night's accounting. A read that
never answers still fails the job, naming the call and how many attempts it made.

## Delivery shape

- Size: medium
- Shape: single-epic
- Rationale: two independent fixes with no shared code, one decision in the integration harness
  and one retry rule in the nightly reports, so the split is one epic with two tasks.

## User Stories

1. As a person reading a red `main` pipeline, I want `test-integration-main` to pass when the
   scaffolder retypes a one-task spec in place, so a red pipeline names a real regression.
2. As the maintainer of the integration suite, I want the harness to wait for the scaffolder's
   handoff rather than for its session to have a turn, so the suite never approves or merges a
   merge request an agent is still working on.
3. As a person who reads the night's report, I want one slow GitLab answer not to lose it, so a
   refused delivery or a stalled role is still named the morning after.
4. As the person who is paged for a red 02:03 schedule, I want a report that never got its answer
   to fail with the call and the attempts, so red still means GitLab did not answer.

## Implementation Decisions

### Item 1: the harness follows the retype

- The delivery shape is read from the merge request's labels after the scaffolder's handoff. A
  spec merge request that now carries `kit::task` is the task merge request, and one that carries
  `kit::epic` is the epic merge request; both continue on the same merge request, and the spec
  approve-and-merge step is skipped. A merge request that still carries `kit::spec` keeps today's
  path: approve to `status::ready`, merge, then wait for one child merge request.
- The orchestrator step that handles an epic already exists and is reused for a retyped epic.
- The wait for the scaffolder on a draft spec ends at its handoff: a report note from the
  scaffolder that is not a start note, or a label change the scaffolder made. A session that merely
  answered by name, or has a turn, no longer ends that wait. This is the same distinction the
  harness already makes between a start note and a report note.
- The job log names the shape it took and the merge request it continues on, so a retyped run and a
  split run are distinguishable in one line.
- The label-to-outcome decision is a pure rule beside the existing split-child rule, so the two
  shapes are one table in one place.

### Item 2: a transient read is retried before the report fails

- Only reads are retried: a `GET` that times out or answers `429`, `502`, `503` or `504`. Writes
  keep their current behaviour, because a retry of a write can duplicate a comment, an issue edit
  or a re-drive.
- At most three attempts per read, with exponential backoff and jitter: about 2 seconds before the
  second attempt and about 8 seconds before the third, each with up to 1 second of jitter. The
  per-request budget stays 30 seconds; the point is another chance for a slow answer, not a longer
  hang.
- Every retry prints one trace line with the call, the attempt number, the failure and the wait. A
  night that needed retries says so instead of looking clean.
- A read that still fails after the third attempt ends the job as today, with the call, the number
  of attempts and the last answer in the message.
- The rule lives at the shared GitLab read path the nightly reports already use, so `stalled-merges`
  and `webhook-deliveries` (and the other nightly reports) get it together and cannot drift apart.

## Testing Decisions

### Item 1

- The label-to-outcome rule gets unit tests beside the existing split-child tests
  ([`src/integration/workflow-wait.test.ts`](../../../src/integration/workflow-wait.test.ts)),
  with the cases the runs show: retyped to `kit::task`, retyped to `kit::epic`, still `kit::spec`,
  and the spec carry-over case where one merge request carries both `kit::spec` and `kit::task`.
- The handoff wait gets tests at the existing `didWork` seam: a start note alone does not end the
  wait, a report note does, a label change the scaffolder made does, and a session with a turn
  does not.
- The live path runs only in `test-integration-main` against real agents; the proof is a run that
  takes the retype path completing from the scaffolder to the merge. A fake split would only test
  the fake.

### Item 2

- The retry decision is tested with the existing injected fetch seam: a fake that times out once
  and answers on the second attempt, one that times out on every attempt, one that answers `503`
  then `200`, and one that answers `404`, which is not retried.
- The trace lines and the final failure message are tested at the report's own logging seam.
- No live test of a slow GitLab.

## Out of Scope

- The other two `test-integration-main` failures today: the provider refusal `insufficient balance`
  on project 1161 (job `144024`, 12:09:42Z) and the 900-second tester resolution on project 1158
  (job `143233`, 07:36Z).
- The twelve merge request pipelines that failed `test-node` at the merge-target gate on conflicts
  with `main` today (`25553` to `25612`), in `relay/server.ts`, `src/sync/frontmatter.ts` and
  `CHANGELOG.md`.
- The scaffolder's choice between retype and split: this spec takes the role's current rules as
  given and makes the harness follow them.
- GitLab's response time at 02:03 and the schedule's concurrency.
- The provider account's balance. It needs a person to top up, not a change here.
- The open `human::question` items from earlier reviews and the indexer daily lane question.

## Further Notes

- **Rejected: make the demo spec large enough that it must split.** That would hide the retype path
  from the suite, which is the path most specs the agency sees will take, and the harness would
  fail again the next time the prompt changes. The harness has to accept what the rules allow.
- **Rejected: retry the whole nightly job.** A job retry re-runs the report from the top and can
  duplicate the issue update and the re-drive ledger lines. Retrying the one read keeps the
  accounting exact.
- The indexer still has no sessions in the last seven days; `KIT_DAILY_JOBS` names only steward,
  guardian and janitor. Open question from earlier reviews, unchanged.
- A provider refusal on 12-31 at 12:09:42Z in project 1161 read `provider refused: insufficient
  balance`; runs at 12:45 and later worked. Worth a look at the account balance.
