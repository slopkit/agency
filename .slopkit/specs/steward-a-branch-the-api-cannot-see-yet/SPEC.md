---
title: A pushed branch is waited for before the merge request is created
kind: spec
mr_iid: 473
---
# A pushed branch is waited for before the merge request is created

Steward review, 2026-12-30 (pipeline `24974`, push started 08:53:30Z, sha `3eb989fe`). Pipeline
`24974` is a `push` pipeline and has no `stalled-merges` or `cleanup-projects` job: those live in
the 02:03 schedule `24797` (sha `2843a067`), which was read first. Jobs are at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

## Problem Statement

`test-integration-main` has failed eight `main` pipelines since 2026-12-19 with the same message,
six of them between 2026-12-26 and 2026-12-30, and pipeline `24974`, this review's own pipeline,
is the latest. In each run the job creates a child project, pushes a branch and asks GitLab for a
merge request from that branch. GitLab answers

`400 {"message":{"source_branch":["does not exist"]}}`

after the job's own `git push` of that branch returned success, and the job has given up before
GitLab reports the branch.

| pipeline | job | date | `[6]` started | last 400 | job gave up | push event for the branch | branch today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `24974` | `137513` | 12-30 | 09:14:28.169Z | 09:14:45.911Z | 09:14:49.868Z | 09:14:55.339Z (project 1142) | `spec/demo` at `73a70894` |
| `24612` | `134838` | 12-29 | 15:36:32.657Z | 15:37:03.924Z | 15:37:09.375Z | 15:37:22.348Z (1132) | `spec/demo` at `0d0b37c5` |
| `23811` | `128234` | 12-28 | 03:09:18.620Z | — | 03:09:38.737Z | 03:09:47.093Z (1106) | `spec/demo` at `f0e3fc8b` |
| `23523` | `125812` | 12-27 | 17:52:42.714Z | — | 17:53:39.428Z | 17:54:03.278Z (1101) | present |
| `22911` | `120876` | 12-26 | 12:55:41.418Z | — | 12:56:26.530Z | 12:56:38.322Z (1088) | present |
| `22900` | `121067` | 12-26 | 12:08:49.572Z | — | 12:09:22.816Z | 12:09:30.305Z (1087) | present |
| `20924` | `106575` | 12-19 | — | — | — | — | same `400` on project 1042 |
| `20824` | `105586` | 12-19 | — | — | — | — | same `400` on project 1041 |

The job's MR-create step retries only this response: five POST attempts with a fixed 2-second
sleep, so it fails 20 to 57 seconds after the push, with between one and four retries logged
(`09:14:34` through `09:14:45` in `137513`). The job time spent on the eight failures is 1729
seconds, and every one is a red `main` pipeline: today's nightly report printed `last-red=24612
test-integration-main` from the 12-29 instance.

The branch was created in every case. The push event for `spec/demo` appears in the project's event
list 5.5 to 24 seconds after the job had already failed, and the branch is present on the project
now.
GitLab documents the cause: its branch list is cached, and a cache that does not reflect the
actual repository state reports a branch that exists as missing
([GitLab Docs, *Troubleshooting merge requests*](https://docs.gitlab.com/user/project/merge_requests/merge_request_troubleshooting/#error-source-branch-branch_name-does-not-exist-when-the-branch-exists);
the vendor support article *Intermittent "Source branch does not exist" when creating merge
requests* describes the same window after a push).

## Solution

After it pushes the spec branch, the integration harness waits until GitLab reports the branch
through the API, then creates the merge request once. The wait is bounded and shows its progress in
the job log. A branch that never appears still fails the job, naming the branch, the project and
the last answer GitLab gave.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one wait in the integration harness; no product code, no configuration, no new
  surface.

## User Stories

1. As a person reading a red `main` pipeline, I want `test-integration-main` not to fail because
   GitLab's branch cache lagged a push, so a red pipeline names a real regression.
2. As a person triaging a failing `test-integration-main` job, I want the job to print how long it
   waited for the branch and what GitLab last answered, so I can tell a slow cache from a branch
   that was never created.
3. As the maintainer of the integration harness, I want a wait bound to one deadline instead of
   blind retries of the merge request create, so a wider GitLab window costs seconds of wait
   instead of a red pipeline.

## Implementation Decisions

- The harness asks GitLab whether the branch exists with a read-only branch lookup, and learns the
  answer from that lookup rather than from a rejected merge request create. Merge request creation
  is attempted once, after the branch is reported present.
- The wait is one deadline covering the poll. It uses the harness's existing bounded wait with its
  existing per-stage wait budget (the `AGENT_WAIT_MS` default of fifteen minutes); no new
  configuration key is introduced. The branch is checked on the standard poll interval rather than
  with a fixed few-second sleep.
- A not-found answer to the branch lookup keeps waiting until the deadline; any other API error
  fails the job at once with that error, because it is not the lag. When the deadline passes
  without the branch, the job fails naming the branch, the project and the last lookup answer.
- Each wait tick prints one line with the elapsed seconds, in the same shape as the harness's other
  waits, and the step prints one line with the time it waited when the branch appears.
- The merge request create keeps its current payload and is not retried: if GitLab still answers
  `source_branch does not exist` after the branch was reported present, the job fails with that
  answer.
- Everything else in the step stays: the same project, labels, scaffold, branch name and merge
  request body.
- No product path changes. The agency's own merge request tools create their branch through the
  API rather than by pushing, so they do not meet this cache lag.

## Testing Decisions

- The live wait runs only in the integration job, against the real GitLab whose cache is the
  subject; a fake cache would only test the fake. That is the same reason the harness's session
  turn probe records for its own database read.
- The decision that turns one branch lookup answer and the elapsed time into "wait", "continue" or
  "fail" is a pure rule and gets a unit test with the three answers the records show: the
  not-found answer while GitLab's cache is behind, a positive answer that ends the wait, and any
  other API error or the deadline passing, which fails. The clock is injected, as in the harness
  wait tests beside it.
- The integration job itself is the proof that step [6] completes without a merge-request create
  retry on the next `main` push.

## Out of Scope

- The other `test-integration-main` failures: the 900-second waits on a role session (`23953`,
  `23194`), the `Rig session ... has turns` probe failure in `24499`, and the push-webhook
  description timeout in `23747`.
- GitLab's branch cache itself, and the `noexec` Git data folder prerequisite its troubleshooting
  page names.
- The relay's and the agency's own merge request creation: they do not create branches by push.
- Any change to the child project, the scaffolded template, the relay webhook, or the label
  handling.
- The open `human::question` items from earlier reviews and the indexer daily lane question.

## Further Notes

- The alternative, retrying the merge request POST longer, as Renovate did in this same race,
  would also have passed these six runs, since the branch appeared later each time. Waiting on the
  read-only lookup is chosen over longer blind POST retries because the POST is a side-effecting
  create and the lookup is cheap, repeatable and says what is missing. Renovate's issue and fix
  are recorded in `RESEARCH.md` beside this file.
- The wait uses the harness's existing bounded poll instead of a new retry loop: a second retry
  loop for the same eventual-consistency case is how the five-attempt loop got a budget
  too short for this GitLab in the first place.
- Retry guidance that informed the choice: AWS's *Timeouts, retries, and backoff with jitter*
  notes that "eventual consistency in systems significantly blurs" the client-error/server-error
  line, so a 400 that succeeds a moment later is expected, and that retries should be bounded and
  capped rather than unlimited. See `RESEARCH.md`.
