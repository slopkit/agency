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

**Outcome:** the nightly stall issue closes on the first clean night after a backlog clears, even when the merges and closes that cleared it were outside the approval-labelled set. A night that loses a recorded merge request with no way to account for it still keeps the issue open and names it.
**Spec:** `.slopkit/specs/steward-a-tracker-that-cannot-close/SPEC.md`.

## Problem and evidence

Job `102946` (2026-12-12 02:03Z) found nothing: `read=0 approved=0 lanes=4 lane-findings=0`. It still kept issue #6 open with:

```text
kept open: 6 merged + 4 closed since the last scan exceed its 1 scanned merge request(s); the arithmetic contradicts the last scan, so treat it as a failed read
```

The guard compared two populations. `scanned` counted approval-labelled open merge requests (0 that night). `merged` and `closed` counted project-wide events (6 and 4): six MRs merged and four draft specs closed, none of them in the approval set. The marker `<!-- scanned:1 … -->` only moves when a stall rewrites the description, so every quiet night after repeated the contradiction, and issue #6 still names `!272` as stalled three days after it merged. A false open that cannot clear on its own is indistinguishable from a broken read, and it teaches the reader to ignore the one signal that says work is stuck.

## In scope

**The description records the set it read.** The description gains one marker holding the iids of the approval-labelled open merge requests the scan read, the same population `scanned` counts today, before the work-label filter. When that marker is present it is the record; `scanned:` stays as context and never overrides it.

**A recorded iid is accounted for by one of four exits.** It is in tonight's approval-labelled read; a merge event inside the window names it; a close event inside the window names it; or it is still open in tonight's open listing without an approval label. Anything else is unexplained.

**A clean night closes only on a complete accounting.** No unexplained iid means the issue closes. An unexplained iid keeps it open, and the reason names every unexplained iid.

**A legacy description reconciles in one night.** A description without the set marker compares the drop its `scanned:` count implies against tonight's read, floored at zero, with the distinct merge and close event names inside the window. The drop is covered only when that many distinct names exist, and only names from complete reads count.

**The marker advances on a complete accounting, even while the issue stays open.** A clean night whose accounting completed writes tonight's recorded set and comments nothing, whether it closed, stayed open for an unjudged lane, or stayed open on a first clean run with a description that predates the marker. A night with an unexplained iid leaves the marker where it was.

**Failed and bounded reads account for nothing.** An `unreadable` event read has no names. A `bounded` event read is a lower bound: it does not account for a recorded iid or cover a legacy drop, and it leaves the marker where it was, even when the events it did read name the iid.

**Project-wide counts stop deciding the close.** The `merged + closed > last.scanned` early return and the count-based floor go. The counts stay in the description, the trace, and the "Since the last scan" sentence as context.

**The trace names the accounting.** One line per clean-night decision carries the recorded set, each accounted iid with its exit (present, merged, closed, open-unlabelled, legacy-drop), and the unexplained iids. No issue lookup is needed to answer "why did it not close".

**Nothing else moves.** The lane question, the re-drive ledger, issue title, mentions, the set of merge requests the report examines, the existing markers, and the comment-on-change rule stay as they are.

## Out of scope

- Counting merges and closes from events; the read and its markers do not change.
- The lane question and the nightly re-drive rules.
- A manual close of issue #6.
- Publish freshness, branch repair, roster assertion, indexer schedule, documentation sweep.
- A per-night dashboard; the issue description and the job trace remain the reading surface.

## Risks and unknowns

- **Which population gets recorded.** Recording the filtered stall candidates instead of every approval-labelled open merge request would silently shrink the protection, because an approval-labelled MR without a work label is still in the set. Check: a run where the approval read returns a merge request with no work label records its iid in the set.
- **Marker completeness and shape.** The recorded set stays one line, as every description marker must, so Markdown does not break the HTML comment. It carries every iid; capping it like the event names would drop MRs from the record and let a lost one pass unaccounted. Check: a set larger than `NAMED_COUNT_LIMIT` round-trips through the marker intact.
- **A bounded read that does name the iid.** It is tempting to accept the named event as an exit; the plan refuses it so a truncated walk can never count as a complete accounting. Check: a bounded merge read naming the recorded iid keeps the issue open and does not advance the marker.
- **Kept-open rewrites drop other fields.** The early-return paths today write nothing, so moving the rewrite earlier can skip the attempts ledger or the merged list. Check: a lane-unjudged night rewrites the description with tonight's recorded set, attempts, and merged list, and posts no comment.
- **The open listing is now an input to the close decision.** The lane question already walks it, and today that walk discards everything that is not a lane candidate. If the listing read fails the run throws before writing, which is safe: no close and no marker move. Check: a failed open listing fails the report without an issue write.
- **Old count-guard tests change meaning.** Several unit cases assert the removed rule (`more events than the last scan`, `scanned < floor`). They are replaced, not deleted, by set cases; the failed-read coverage must survive the rewrite. Check: the suite still has a kept-open case for each of unreadable and bounded reads.

## Dependencies

None. The report already reads tonight's approval-labelled set, the open listing, and the merge and close events inside the window.

## Approach

The close decision becomes one accounting function in the tracker's description logic: given the recorded set (or the legacy drop), tonight's approval-labelled iids, the open listing's iids and their labels, and the two event reads, it classifies each recorded iid and returns the accounting, complete or not. Keeping it pure and I/O-free matches the module's existing split between comparison keys and the GitLab sequence, and it lets the caller print the accounting into the trace from the returned result rather than logging from inside the writer. The report's only new fact is the open listing's full iid and label map, which the lane walk already fetches; it keeps that instead of only the candidates.

Rejected: asking GitLab per recorded iid whether it is still open or still approved. That is one request per recorded MR where the listing is already in hand. Rejected: dropping the guard and comparing the all-open count with all events. A read that truly returns nothing during a burst would then close the tracker, which is the failed-read protection this spec keeps. Rejected: subtracting only approval-labelled merges, since the API cannot filter merges by the label they carried, so that needs a label-event read per merged MR.

## Acceptance criteria

- A description written by a clean night carries the recorded approval-labelled iid set in its own HTML marker beside the existing markers, and the marker survives a set larger than the event-name limit.
- A description that carries both the set marker and a disagreeing `scanned:` count is judged by the set marker.
- On a clean night each recorded iid is classified by one of the four exits, and the issue closes only when none is unexplained. When the issue stays open, the reason names every unexplained iid.
- A description with no set marker reconciles in one night when the drop its `scanned:` count implies is covered by that many distinct merge or close event names from complete reads; it closes and writes the set. When one event covers part of a larger drop, the issue stays open and the reason names the uncovered drop.
- A burst of project-wide merges and closes outside the set does not keep a tracker open when every recorded iid is accounted for.
- A recorded iid that only a `bounded` or `unreadable` event read touches is unexplained: the issue stays open and the description marker is left as it was.
- A clean night kept open for a reason outside the accounting, such as an unjudged lane, writes tonight's recorded set, the attempts ledger, and the merged list to the description and posts no comment.
- A first clean night on an issue whose description has no scan marker at all writes tonight's recorded set, stays open, and posts no comment.
- The trace prints one accounting line per clean-night decision naming the recorded set, each accounted iid with its exit, and the unexplained iids.
- The lane question, re-drive, issue title, mentions, and the merge requests the report examines behave as before.

## Proof

Unit tests in the tracker's fixture seam replay the nights from the spec, each with a named assert on the action, the reason, the written marker, and the comment count:

- Tonight as a set: recorded `{272}`, a merge event naming `272`, empty tonight set, closes; the description keeps `!272`'s merge time.
- Tonight as it happened: `scanned:1`, empty tonight set, merge events naming `272` through `303`, closes in one night and writes the set.
- Failed read: recorded `{272, 283}`, no events, empty tonight set, kept open with both iids named.
- Label removed while open: recorded `{272}`, empty tonight set, no events, `272` in the open listing without an approval label, closes.
- Bounded or unreadable event read naming `272`: recorded `{272}`, empty tonight set, kept open, marker unchanged.
- Legacy drop not covered: `scanned:3`, empty tonight set, one merge event, kept open with the uncovered drop named.
- Burst outside the set: recorded `{272}`, the same iid also in tonight's set or named by one merge event, ten unrelated merges and closes, closes.
- Clean night kept open by an unjudged lane: description carries tonight's set, attempts, and merged list; no comment.
- First clean night with no scan marker: set written, kept open, no comment.

Report-seam tests in the run fixture (`scripts/report-stalled-merges.test.ts`, which stubs the GitLab API for a whole night) cover what the sink cannot see: the recorded set comes from the approval-labelled read including a merge request with no work label, the open listing supplies an iid with its approval label stripped, and the trace line carries the exits and the unexplained iids.

Run `npm test`, the type check, and lint in `devenv shell`. Live proof is the next 02:03 run after deploy: issue #6 closes with a trace line naming `!272` merged, while `!304` and the four `status::ready` items stay open and unmentioned.

## Open decisions

None.
