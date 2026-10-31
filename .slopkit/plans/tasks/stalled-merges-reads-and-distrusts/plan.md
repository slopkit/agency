---
title: stalled-merges reads approved MRs at GitLab and refuses to close on a short read
status: "status::draft"
kind: task
parent: checks-that-read-back-what-they-claim
spec: steward-green-nightly-that-fails
source_mr_iid: 105
split_from_mr_iid: 105
mr_iid: 109
---
Spec: `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` items 1 and 2 (spec MR !99). Epic: `.slopkit/plans/epics/checks-that-read-back-what-they-claim/plan.md`, Task A. No relay deploy — this task changes only the report script, the GitLab client and CI.

**Outcome:** the nightly stall report stops answering "nothing found" when it could not look. It asks GitLab for approved MRs with the filter GitLab applies server-side, prints what it read (`read=`/`approved=`/`pages=`), and keeps the stall tracker open when a scan comes back smaller than the last good one. The main pipeline can no longer reach the integration stage without a test stage.

**Files:** `scripts/report-stalled-merges.ts`, `src/gitlab/client.ts`, `src/gitlab/client.test.ts`, `src/integration/stall-issue.ts`, `src/integration/stall-issue.test.ts`, `.gitlab-ci.yml`.

## A1. The stall read asks GitLab, and says what it read

- `src/gitlab/client.ts`: add `listMergeRequestsByLabels(labels: readonly string[])` beside `listOpenMergeRequests` (`:486-523`). Same paging loop over `x-next-page`, same `with_merge_status_recheck=true`, plus `&labels=${encodeURIComponent(labels.join(","))}` (GitLab ANDs label names within the parameter). No `with_labels_details`.
- `scripts/report-stalled-merges.ts`: call it once with `APPROVAL_LABELS`, keep the `WORK_LABELS` predicate, and log `report-stalled-merges: read=<n> approved=<candidates> pages=<p>`. Return `pages` as a second field on the result — one extra field, not a second request.
- `src/gitlab/client.test.ts`: one case proving the query carries the encoded `labels=status::approved,status::deploy-approved` and follows `x-next-page`; one case proving a 403 rejects.

## A2. A shrinking read is a failure, not a fix

- Carry the last good scan count in the issue description as `<!-- scanned:38 at:2026-10-29T02:03:39Z -->`; pure helper `recordedScan(description)` next to `issueAlreadyRecords`.
- `syncStallIssue` gains `scanned: number` and `mergedSince: number` on `StallIssueOpts`, stays I/O-free. The script computes `mergedSince` with one `merge_requests?state=merged&updated_after=<at>` call, `<at>` from the marker.
- Close only when `scanned >= lastGood - mergedSince`, and never when there is no recorded count (a first run closes nothing). Otherwise keep it open, add `kept open: scanned=15 < last-good 38 - merged 2; treat as read failure, not a fix` to the result and the trace.
- A run that reports stalls writes the new `scanned` marker in the same description rewrite.
- Tests in `src/integration/stall-issue.test.ts`: clean run at `scanned=38` against a body recording `38` closes (existing case, updated); `scanned=15` against `38` does not close and leaves `state_event` unset; a first run with no recorded count closes nothing; a `mergedSince` large enough to cover the drop allows the close.

## A3. The integration stage cannot exist without the test stage

`.gitlab-ci.yml` `test-integration-main` (`:246-260`): add `- job: test-node` as a **required** need. Leave `publish-agents (optional)` optional. Do not touch `test-integration` (the MR lane).

The main-pipeline edge only shows after merge; say so in the MR rather than faking it.

## Acceptance

- `npm test` green, including the new client and stall-issue cases.
- A local `--no-issue` run prints a `read=`/`approved=`/`pages=` line whose `approved` count matches `GET /merge_requests?state=opened&labels=status::approved`.
- A stubbed short read leaves the issue untouched and prints `kept open`; the trace never says `issue: closed` unless the scan covered the last good count.

## Risks carried from the epic

- `scanned - merged` is a conservative heuristic: a real drop can keep the tracker open one night. One wrong non-close costs a night of noise; one wrong close costs the tracker.
- The `test-node` need closes the observed shape (`16353`: the job did not exist), not a ruled-out `skipped` need. If a vacuous green recurs, that is a new finding.
