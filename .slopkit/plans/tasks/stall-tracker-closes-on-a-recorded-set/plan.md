---
title: The stall tracker closes on a recorded set of merge requests
status: "status::draft"
kind: task
spec: steward-a-tracker-that-cannot-close
source_mr_iid: 305
split_from_mr_iid: 305
mr_iid: 318
---
# The stall tracker closes on a recorded set of merge requests

**Outcome:** the nightly stall issue closes on the first clean night after a backlog clears, even when the merges and closes that cleared it were outside the approval-labelled set. A read that loses a recorded merge request with no way to account for it still keeps the issue open and names it.

**Spec:** `.slopkit/specs/steward-a-tracker-that-cannot-close/SPEC.md`. Delivery shape: medium, single task — one close rule, its description marker, and the tests that replay the nights.

## Problem and evidence

Job `102946` (2026-12-12 02:03Z) found nothing: `read=0 approved=0 lanes=4 lane-findings=0`. It still kept issue #6 open with:

```text
kept open: 6 merged + 4 closed since the last scan exceed its 1 scanned merge request(s); the arithmetic contradicts the last scan, so treat it as a failed read
```

The guard compared two populations: `scanned` counted approval-labelled open merge requests (0 that night), while `merged` and `closed` counted project-wide events (6 and 4). Six MRs merged and four draft specs closed that night; none of them were in the approval set. The marker `<!-- scanned:1 … -->` only moves when a stall rewrites the description, so the tracker stayed open on every quiet night after, naming `!272` (merged 2026-12-12) as a stall.

## In scope

**The close rule is a set comparison.** The description records the iids of the approval-labelled open merge requests the scan read, in its own marker beside the existing markers. A recorded iid is accounted for by exactly four exits:

1. it is in tonight's approval-labelled read;
2. a merge event inside the window names it;
3. a close event inside the window names it;
4. it is still open in tonight's open listing without an approval label (a reviewer moved it to `status::changes-requested`, or the label was otherwise stripped while the work stayed open).

Anything else is unexplained. A clean night closes when every recorded iid has one of those exits; otherwise it keeps the issue open and the reason names the unexplained iids.

**A legacy description reconciles in one night.** A description without the recorded set compares its implied drop (`scanned` minus tonight's approval-labelled read, never below zero) against the distinct merge and close event names inside the window. The drop is covered only when that many distinct names exist; then the night may close and writes the recorded set either way.

**The marker advances on a complete accounting, even when kept open.** A clean night whose accounting completed (no unexplained iid and no uncovered legacy drop) rewrites the description with tonight's recorded set, whether it closes or is kept open by an unjudged lane or another non-accounting reason. It still comments nothing. A night stopped by a failed or bounded read leaves the marker where it was.

**Failed and bounded reads explain nothing.** An `unreadable` merge or close read accounts for no iid and subtracts nothing. A `bounded` read is a lower bound, not a name: a recorded iid it does not individually name stays unexplained and keeps the tracker open. Neither read retires the marker.

**Project-wide counts stop deciding the close.** The `merged + closed > last.scanned` early return goes, and so does the count-based floor. The counts remain in the description, the trace, and the "Since the last scan" sentence as context.

**The trace names the accounting.** Every clean-night close decision logs one line carrying the recorded set, each accounted iid with the exit it took (present, merged, closed, open-unlabelled), and the unexplained iids, so the CI trace answers "why did it not close" without opening the issue.

**Where the change lands.** The rule lives in the tracker's issue writer (`src/integration/stall-issue.ts`), fed from the reads the report already makes (`scripts/report-stalled-merges.ts`): tonight's approval-labelled iids, and the open listing the lane question already walks (which iids are still open, and whether each still carries an approval label). Add the description marker beside the existing ones. The lane question, re-drive, issue title, mention, and set of merge requests examined do not move.

## Acceptance criteria

- A description written by this report carries the recorded approval-labelled iid set in its own HTML marker, beside the existing markers; a description without it is read as a legacy marker and still closes in one night when the implied drop is covered by distinct merge or close event names.
- On a clean night every recorded iid is classified by exactly one of the four exits, and the issue closes only when none is unexplained. The reason on a kept-open night names every unexplained iid.
- The old `merged + closed > last.scanned` early return and the count-based floor no longer decide the close; a burst of project-wide merges and closes does not keep a tracker open when every recorded iid is accounted for.
- A recorded iid covered only by an `unreadable` or `bounded` read is unexplained: the tracker stays open and the description marker is left as it was.
- A clean night kept open for a reason other than the accounting (for example an unjudged lane) writes tonight's recorded set to the description and comments nothing when the accounting itself was complete.
- The trace prints one accounting line per clean-night decision naming the recorded set, each accounted iid with its exit, and the unexplained iids.
- The lane question, re-drive, issue title, mention, and the set of merge requests the report examines behave as before.

## Proof

Unit tests in the tracker's fixture seam replay the nights from the spec (the GitLab API stubbed for a whole run; the tracker's own fixture seam for the close decision):

- Set replay of tonight: recorded `{272}`, a merge event naming `272`, empty tonight set → closes; the description keeps `!272`'s merge time.
- Actual tonight: `scanned:1`, empty tonight set, merge events naming `272`–`303` → closes in one night and writes the recorded set.
- Failed read: recorded `{272, 283}`, no events, empty tonight set → kept open, reason names both iids.
- Label removed while open: recorded `{272}`, empty tonight set, no events, `272` in the open listing without an approval label → closes.
- Bounded or unreadable event read: recorded `{272}`, empty tonight set, a bounded merge read naming `272` → kept open.
- Legacy count not covered: `scanned:3`, empty tonight set, one merge event → kept open, reason names the uncovered drop.
- Burst outside the set: recorded `{272}`, merge event naming `272`, ten project-wide merges and closes → closes.
- Clean night kept open for an unjudged lane → description rewritten with tonight's recorded set, no comment.

Run the project's checks (`npm test`, types, lint) in `devenv shell`. Live proof after deploy is the next 02:03 run: issue #6 closes with a reason naming `!272` merged, while `!304` and the four `status::ready` items stay open and unmentioned.

## Out of scope

- Counting merges and closes from events; the report reads the existing markers unchanged.
- The lane question and nightly re-drive rules.
- A manual close of issue #6.
- The publish freshness, branch repair, roster assertion, indexer schedule, and documentation sweep.
- Any per-night dashboard; the issue and trace stay the reading surface.
