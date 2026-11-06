---
title: A merge clears its status label, and the stall tracker names merged MRs that kept one
status: "status::draft"
kind: task
parent: record-that-does-not-outlive-the-work
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 140
split_from_mr_iid: 140
mr_iid: 142
---
Spec: `.slopkit/specs/steward-proofs-that-outlive-their-subject/SPEC.md` item 2 (spec MR !139). Epic: `.slopkit/plans/epics/record-that-does-not-outlive-the-work/plan.md`, Task A. Starts from `main`; nothing blocks it.

**Outcome:** a merged MR carries no `status::*` label, and the nightly stall report names merged MRs that escaped with one. No new red job.

**Defect it fixes.** `!137` merged `2026-11-05T19:28:21Z` still carries `human::approved,kit::task,status::blocked`; `!133` merged on 11-04 still carries `status::deploy-approved`. Job `80007` read six open MRs and reported neither, because a report that lists only open MRs cannot see a label swallowed on a closed one. `ROUND_STATUSES` counts `status::*` label events, so such a record is input to the round budget, and it claims the one state only a human should lift.

**Files:** `src/tools/core/gitlab-actions.ts`, `relay/server.ts`, `src/gitlab/client.ts`, `scripts/report-stalled-merges.ts`, plus `src/tools/gitlab-actions.test.ts`, `relay/server.test.ts`, `src/gitlab/client.test.ts`, and a new `scripts/report-stalled-merges.test.ts` beside `scripts/cleanup-projects.test.ts` in the established shape (`export function main(args, env, deps)`).

## A1. The merge strip

`src/tools/core/gitlab-actions.ts`, on the successful branch (the `{ merged: merged.state === "merged", … }` return near `:548`):

- Only when `merged.state === "merged"`, write back the same label list minus every label beginning `status::`, via the existing `gitlab.updateMergeRequest(mrIid, { labels })`.
- Filter on the `status::` **prefix**, never on `ROUND_STATUSES` (`src/gitlab/status-machine.ts:34`) — that constant lists five statuses, while `draft` and `blocked` are labels too.
- Keep `human::approved`, every `kit::*` label, and any human label.
- Wrap the label call in its own `try`/`catch`: on failure log one line (`merge: status labels not cleared (…)`) and still return `{ merged: true }`. A label write never turns a successful merge into a red tool call.
- Reuse the label list already held on `mr.labels`; do not re-read the MR.
- Doc comment records that merging is the last act, so a same-turn `mr_set_status` would re-add a label — the fix is the comment, not a lock; A2's tracker pass is the alarm.
- Named risk, in the comment: `updateMergeRequest({ labels })` writes the whole list this process read, so a concurrent human label edit in that window is lost. The window is one call on an already-merged MR; a label-events round trip buys nothing.

## A2. The relay mirror

`relay/server.ts`: the same strip where the merge reconcile rewrites the label list, so a merge from the console and a merge from `mr_merge` leave the same record. `defaultSetHumanApproval` (`:939`) is the natural seam — it already runs on the merge path after `reconcileMergeApproval`. The doc comment notes the ordering: the approval mirror and the status strip are two writes on the merged MR, and the strip must not remove `human::approved`. If a cleaner seam turns up (one post-merge label write), take it: the acceptance line is "no `status::*` label on a merged MR", not a particular call site.

## A3. The nightly pass

- `src/gitlab/client.ts`: new `listMergedMergeRequests({ updatedAfter, perPage })` — one page, `state=merged&updated_after=…&per_page=100&page=1`, mapped like the other listings (`labels: mr.labels ?? []`). `listMergeRequestsByLabels` hard-codes `state=opened` and `countMergeRequestsMergedSince` (`:564`) is `per_page=1` for the `x-total` header, so neither can serve.
- `scripts/report-stalled-merges.ts`: one bounded pass over MRs merged since `recordedScan().at`. For each hit still carrying a `status::*` label, print `merged-with-status <iid> <labels>` and hand the iids to `syncStallIssue` as a new required `StallIssueOpts` field (`mergedWithStatus: readonly number[]`), whose `bodyFor` renders a `Merged with an open status label:` section.
- It stays **out of** `stallDigest`'s key: a stale merged MR is a hygiene line, not a stall, and must not keep the tracker open past the stalls it exists for. It rides the comment the stalls already cause; on a zero-stall night it is trace-only.
- No `lastScan` marker means no pass at all — "since the last scan" with no scan is an unbounded read this guard forbids.
- A read failure logs and yields an empty list; the job never goes red.

## A4. Tests

- `src/tools/gitlab-actions.test.ts`, beside the `not_human_approved` case (`:535`): a merged MR carrying `status::blocked` produces `updateMergeRequest(3, { labels: "human::approved,kit::task" })`; a throwing label update still returns `merged: true`.
- `relay/server.test.ts` for the mirror.
- `src/gitlab/client.test.ts` for `listMergedMergeRequests`, beside the count test, with the stub fetch.
- `scripts/report-stalled-merges.test.ts` using the two real records (`!133`, `!137`) as fixtures: the line for each, nothing without a marker, exit 0 either way.

**Unaffected by construction:** `stalledApprovedMerges` reads label *events*, and `listMergeRequestsByLabels` reads `state=opened`, so a merged MR cannot re-enter the stall report through this change.

**Done when:** the unit test fails if the label strip is removed; a merge of an MR carrying `status::blocked` leaves no `status::*` label behind; the tracker names `!133`/`!137`-shaped records when a scan marker exists.
