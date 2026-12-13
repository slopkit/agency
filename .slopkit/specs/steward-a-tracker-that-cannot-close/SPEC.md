---
mr_iid: 305
---
# A clean night after a burst cannot close the stall tracker

Steward review, 2026-12-13 (pipeline `20395`, scheduled 02:03:21Z, sha `71a63433`). The night's
`stalled-merges` job read first, then the seven days to 2026-12-12, every open `kit::*` merge
request, the group roster, the four schedule rows, and the report's own tracker. Nothing here
changes a merge request, a label, or a secret value.

## Problem Statement

The nightly stall tracker promises, in the body it writes, that it "closes when a run finds
nothing". Tonight it found nothing, and it did not close.

Job `102946` (green) ended:

```text
report-stalled-merges: read=0 approved=0 pages=2 merged-since=6 closed-since=4 lanes=4 lane-findings=0 lane-unjudged=0
0 approved merge request(s) with no merge step
0 work merge request(s) with a status role that never ran
issue: kept-open #6 (kept open: 6 merged + 4 closed since the last scan exceed its 1 scanned merge request(s); the arithmetic contradicts the last scan, so treat it as a failed read)
```

Issue [#6](https://gitlab.techtailors.net/slopkit/agency/-/issues/6) is still open, titled
"Merge requests nobody is moving (2)", and still lists `!272` at `status::deploy-approved
conflict 212h` — a merge request that merged on 2026-12-12T06:51:44Z. Its recorded scan is
`<!-- scanned:1 at:2026-12-12T02:03:52.361Z -->`.

What actually happened in the window: the owner cleared the backlog. Six merge requests merged
(`!303`, `!302`, `!301`, `!299`, `!283`, `!272`) and four draft specs closed (`!274`, `!261`,
`!238`, `!236`) between 2026-12-12T02:03Z and tonight. The open set now holds five merge requests,
none approved: four `kit::*` items at `status::ready` (`!282`, `!287`, `!292`, `!300`) and one
unlabelled CI merge request (`!304`).

The two numbers the guard compares are not the same population:

- `scanned` is the count of **approval-labelled** open merge requests — `0` tonight.
- `merged` and `closed` are **project-wide** event counts — `6` and `4` tonight.

So a burst of ordinary merges and closes can always exceed a scan of approved merge requests.
The guard was written knowing that ("it fires on a genuine burst too"), and it names the cost as
"a tracker open one night too long". Tonight shows the cost is longer than one night: the marker
only moves when a stall rewrites the description, and no stall exists. On the next quiet night
the floor is `last.scanned - merged - closed = 1 - 0 - 0 = 1`, tonight's scan is `0`, and the
tracker stays open again for a reason that reads like a failed read. A reopened read failure and a
cleared backlog are indistinguishable, so the issue keeps asserting a stall that is gone.

That is the cost to the reader: the one page that says whether anything is stuck is wrong in the
safe direction, permanently, until a merge happens to make the arithmetic close it. An issue that
stays open when nothing is wrong trains the person who watches it to ignore it.

The owner also cleared the backlog that this tracker was opened for, which is the outcome it
exists to produce. It should be able to say so.

## Solution

The tracker compares the **set** of approval-labelled open merge requests it read, not a count of
them against project-wide events. A recorded merge request leaves that set for exactly four
reasons: it is in tonight's read, a merge event inside the window names it, a close event inside
the window names it, or it is still open in tonight's open listing without an approval label — a
reviewer moving it to `status::changes-requested` strips `status::deploy-approved`, and the MR is
still the same work. Anything else is unexplained: the tracker stays open and names the iid.

A clean run closes on the first night every recorded merge request is accounted for, even when a
person cleared ten merge requests that were never approved. A description written before the set
existed reconciles in that same night: its `scanned:` count is a count of the same population the
set will record, so the drop it implies must be covered by that many distinct merge and close event
names.

The project-wide counts stay in the description and the trace as context. They stop deciding
whether the tracker may close.

## Delivery shape

- Size: medium
- Shape: single-task — one tracker rule, its description marker, and the tests that replay tonight
- Rationale: one close decision and the evidence it reads, two of them already read tonight; no
  second surface and no migration.

## User Stories

1. As the person watching the stall tracker, I want it to close on the first clean night after a
   backlog clears, so an open issue means something is stalled now.
2. As the steward reading the trace, I want each recorded merge request named with the exit it
   took — merged, closed, still open unlabelled, or unexplained — so I can check the close without
   re-running the API.
3. As the person who relies on the guard, I want a read that lost a recorded merge request with no
   event to keep the tracker open, so a broken read cannot close it.

## Implementation Decisions

- **The close rule is a set comparison.** The description records the iids of the approval-labelled
  open merge requests the scan read. A clean run may close when every recorded iid is in tonight's
  set, named by a `merged:` or `closed:` event inside the window, or still open without an approval
  label in tonight's open listing. It keeps the tracker open, naming the iids, when one is in none
  of the four.
- **A legacy description reconciles in one night.** `scanned:` counts the same population the set
  will record, so a description without the set compares the drop it implies (`scanned` minus
  tonight's read, never below zero) with the distinct event names inside the window: the drop must
  be covered by that many names. It closes when they cover it, and writes the set either way.
- **The marker advances on a clean night whose accounting is complete.** Even when the tracker stays
  open — an unjudged lane, a legacy drop no event name covers — the run rewrites the description
  with tonight's set and comments nothing. Otherwise a kept-open night keeps comparing against the
  same population until a stall rewrites it, which is the trap this spec exists to close.
- **The project-wide counts stop deciding the close.** The `merged + closed > last.scanned` early
  return goes. The counts remain in the description, the trace, and the "Since the last scan"
  sentence, because they are useful context and a reader can check them. They no longer gate the
  close, because a merge request outside the approval set was never in it.
- **A failed read is still a failed read.** An `unreadable` merge or close read explains nothing and
  subtracts nothing. Neither does a `bounded` one: a lower bound is not a name, so a recorded iid it
  does not cover keeps the tracker open and leaves the marker where it was until a complete read
  returns.
- **The trace names the accounting.** A new line reports the recorded set, the accounted iids with
  the exit each took, and the unexplained iids, so the CI trace answers "why did it not close"
  without opening the issue.
- **Where the change lands.** The rule lives in the tracker's issue writer
  ([`src/integration/stall-issue.ts`](../../../src/integration/stall-issue.ts)) and the scan passes
  both sets from reads it already makes
  ([`scripts/report-stalled-merges.ts`](../../../scripts/report-stalled-merges.ts)): the
  approval-labelled read, and the open listing the lane question already walks. The description
  marker joins the ones already written there.
- Nothing else about the report moves: the lane question, the re-drive, the issue title, the
  mention, and the set of merge requests examined are unchanged.

## Testing Decisions

The report already has a unit seam where the GitLab API is stubbed for a whole run, and the tracker
has its own fixture seam. The behaviour under test is a nightly close decision, so the tests belong
in the tracker's seam, replaying real nights rather than asserting on a helper.

- Tonight, replayed as a set: a recorded set of `{272}`, a merge event naming `272`, and an empty
  tonight set close the tracker; the description keeps `!272`'s merge time.
- Tonight, replayed as it actually happened: `scanned:1`, an empty tonight set, and merge events
  naming `272`–`303` close the tracker in one night and write the set.
- A failed read: a recorded set of `{272, 283}`, no events, and an empty tonight set keep it open,
  and the reason names both.
- A label removed while the MR is still open: a recorded set of `{272}`, an empty tonight set, no
  events, and `272` in the open listing without an approval label close the tracker.
- A bounded or unreadable event read: a recorded set of `{272}`, an empty tonight set, and a bounded
  merge read naming `272` keep it open — a lower bound is not a name.
- A legacy count no event covers: `scanned:3`, an empty tonight set and one merge event keep it open,
  and the reason names the uncovered drop.
- A burst outside the set: a recorded set of `{272}`, a merge event naming `272`, and ten
  project-wide merges and closes close the tracker.
- A clean night kept open for an unjudged lane rewrites the description with tonight's set and
  comments nothing.

After deploy, the next 02:03 run is the live proof: issue `#6` closes with a reason naming `!272`
merged, while `!304` and the four `status::ready` items stay open and unmentioned.
## Out of Scope

- **Counting merges and closes from events.** `!288` shipped that; this spec reads its markers and
  does not change them.
- **The lane question and the nightly re-drive.** They keep their current rule.
- **Issue `#6`'s manual close.** The next run does it; no person needs to touch the issue for this
  change to prove itself.
- **The indexer's missing schedule and the documentation sweep.** That is the closed `!274` and the
  open `!300`; this spec does not reopen the fleet reconciliation.
- **The publish freshness, the orphaned branch repair, and the roster assertion.** `!282`, `!287`
  and `!292` own those.
- **A per-night dashboard of the tracker.** The issue and the trace are the reading surface.

## Further Notes

- Rejected: drop the guard and compare the all-open count to all events. It is a smaller change,
  but a read that returns zero open merge requests during a real burst would close the tracker with
  no way to tell it from a cleared backlog. The set comparison keeps the failed-read protection
  without counting merge requests that were never in it.
- Rejected: subtract only approval-labelled merges from the floor. The merge-request API has no
  "carried this label at merge time" filter, so it would need a label-event read per merged merge
  request; the set the run already reads is cheaper and exact.
- The third exit costs no read: the report already walks the open listing for the lane question
  and drops it. Asking the host whether a specific iid still carries an approval label would be one
  request per recorded merge request, and tonight's five-item open set is already in hand.
- Rejected: keep the legacy description on today's rule for a night and write the set later. The
  night after deploy is a clean one, so `#6` would keep asserting a stall for a second night, and a
  legacy marker only moves when a stall rewrites it — the bug this spec is fixing.
- The prior decision is in `!288`: the guard was accepted as "a night of attention in the wrong
  direction". Tonight is that night, and the tracker cannot recover from it without a stall. This
  spec revises the decision with the observed cost, not with a theory.
- Priority: medium. The report is the fleet's only automatic statement that something is stuck; a
  false open is cheap per night and expensive across a week of clean nights.
