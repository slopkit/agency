---
mr_iid: 288
---
# A merge count that counts description writes

Steward review, 2026-12-09 (pipeline `19931`, scheduled 02:03, sha `c67133ef`). The night's jobs were
green, and one of them told a false story: `stalled-merges` reported four merges in a window where
nothing merged, and the number it reported is the same number that decides whether a failed read may
close the stall tracker.

## Problem Statement

### The tracker's merge count is a record-edit count

Tonight's trace (job `100646`):

```text
report-stalled-merges: read=1 approved=1 pages=2 merged-since=4 closed-since=0 lanes=5 lane-findings=0 lane-unjudged=0
```

and the tracker it maintains, issue [#6](https://gitlab.techtailors.net/slopkit/agency/-/issues/6),
now reads `Since the last scan: 4 merged, 0 closed.`

No merge request merged in that window. `main` has not moved past `c67133ef` (merged 2026-12-06
14:47Z), and the open set is the same nine merge requests as yesterday. Measured against the host on
this run, from the marker recorded in the issue (`2026-12-08T02:04:08Z`):

| read | answer |
|------|--------|
| `state=merged&merged_after=2026-12-08T02:04:08Z` | `X-Total: 0` |
| `state=merged&updated_after=2026-12-08T02:04:08Z` | `X-Total: 4` |
| `state=all&updated_after=2026-12-08T02:04:08Z` | `X-Total: 5` |

The four are `!168` (merged 2026-11-10T11:42:15Z), `!245` (2026-11-22T17:17:52Z), `!248`
(2026-11-23T22:13:16Z) and `!265` (2026-11-28T13:50:18Z). None of them changed state in the window.
Their *descriptions* changed: each carries four system notes `changed the description` by
`kit-relay-ci` between 2026-12-08T02:12:53Z and 02:18:13Z, which is what puts their `updated_at`
inside the window. The count is reading `updated_at` and calling it a merge.

The cost is not the wrong number. That number is also the repair tolerance: the tracker closes only
when tonight's scan is no smaller than `last.scanned - merged - closed`. Tonight's recorded scan is
`scanned:1` and the tolerance is `1 - 4 - 0 = -3`, so any scan at all — including a scan that read
nothing and found nothing — clears the floor and closes the issue, while `!272` still sits at
`status::deploy-approved` for 140 hours. The guard written to catch a failed read is disarmed by a
description edit on a merge request merged three weeks ago, and the trace cannot show it, because the
number looks like an ordinary one.

Closures have the same shape. They are derived as `all - opened - merged - locked` over the same
`updated_after` reads, so an old closed merge request whose description is edited lands in `all`,
in none of the narrower reads, and is counted as a fresh closure — the same tolerance, widened by a
different write.

### What a reader cannot check

The tracker states a number and no names. `Since the last scan: 4 merged` cannot be verified from
the issue, so a person who doubts it re-runs the API by hand — which is how the table above was
built.

## Solution

The nightly tracker counts merge and close *events* inside its window: a merge counts when the merge
request's merge time is inside the window, a closure when its close time is. The counts are printed
with the merge requests they counted, so a reader can check them in the issue instead of the API.
Arithmetic that contradicts the previous scan is reported as a read failure that keeps the tracker
open, never as a wider tolerance.

## Delivery shape

- Size: tiny
- Shape: single-task — this spec is retyped in place to the task that implements it, so there is no
  spec merge and no split
- Rationale: two counting reads and one guard's arithmetic, with the tests that prove the replay of
  this night. One MR, one shippable change.

## User Stories

1. As the person reading the nightly tracker, I want "4 merged" to mean four merge requests merged
   inside the window, so the tally describes the week it claims to describe.
2. As the steward reading last night's trace, I want the counted merge requests named, so I can check
   the claim from the issue without re-running the API.
3. As the person who relies on the tracker staying open when a read breaks, I want counts that
   contradict the previous scan named as a failed read, so a description edit cannot close a tracker
   that still reports a stall.

## Implementation Decisions

- **The merge count is event-keyed.** The merge-request list filter for merges by date is
  `merged_after` — "Returns merge requests merged on or after the given date and time" — and it is
  the one the count reads. `updated_after` stays where the question is genuinely about records that
  changed, which is not this one.
- **Closures are event-keyed too, from the record.** The host exposes no close-date filter, so the
  `state=closed&updated_after=` candidates are read as the count already reads them and kept only
  when their close timestamp is inside the window. A candidate page that fills up makes the count a
  lower bound, which is printed as a lower bound and used as one: the strict direction is the one
  that keeps the tracker open.
- **The counts carry their names.** The tracker records `merged:<iid>@<merged_at>` and
  `closed:<iid>@<closed_at>` lines beside the two numbers, bounded to what the read returned, the way
  it already records the stalls it found. The digest text names them for the same reader.
- **An impossible result is a failed read.** When `merged + closed` exceeds the previous scan, the
  two counts cannot both describe the same open list; the tracker stays open and says the arithmetic
  contradicts the last scan. That replaces a negative floor, which no scan can fail. The merge and
  close counts are project-wide while the recorded scan counts only approval-labelled open merge
  requests, so a burst — six merges in a window whose last scan held two — exceeds it with nothing
  wrong. The report cannot tell that from a broken read, so it keeps the issue open and repeats the
  finding until a stall rewrites the marker: a night of attention in the wrong direction, never a
  tracker closed on a read that may have missed merge requests.
- **The trace says which reads produced the numbers.** The summary line keeps `merged-since=` and
  `closed-since=` and names the lower-bound case when it occurs, so tomorrow's reader sees the
  difference between "none merged" and "could not tell".
- Nothing else about the report moves: the lane questions, the finding list, the re-drive, the issue
  title and the set of merge requests examined are unchanged.

## Testing Decisions

The report already has a unit seam where the GitLab API is stubbed for the whole run, and this work
belongs there rather than in a new helper: the behaviour under test is a nightly report's arithmetic,
not a client method.

The first fixture is tonight, replayed: the four merge requests above returned as `updated_after`
hits with their real merge times outside the window, so the run prints `merged-since=0` and the
tracker names no merge. A second fixture is a genuine merge inside the window, counted and named with
its merge time. A third covers the contradiction: a previous scan of one with two merges inside a
window keeps the issue open and names the arithmetic.

After deploy, the next 02:03 run is the live proof: `merged-since=0` with no named merge, while the
same window still answers four to `updated_after` — and, if a merge happens first, that merge request
named with its merge time.

## Out of Scope

- **Who rewrote four merged descriptions on 2026-12-08.** Sixteen description writes by
  `kit-relay-ci` between 02:12:53Z and 02:18:13Z are this spec's input, not its subject. The writing
  identity is a CI token, the merge requests were long merged, and the same behaviour on a larger
  scale would be worth its own look; the count must be true whatever writes arrive.
- **The orphaned merge lanes.** Nine open merge requests share no commit with `main`; that repair is
  `!287` and is not re-filed here.
- **The publish failure and the unnamed red `main`.** `!282` covers both.
- **A per-merge latency or throughput metric.** The tracker answers "is anything stuck", and one
  honest count is enough for that.
- **The merged-with-status listing's `updated_after` read.** It asks which merged merge requests
  still carry a status label, and it changes no count, no floor and no close decision, so a
  description edit on an old merged merge request can still re-surface one there. Switching that
  read would move the set of merge requests the tracker reports, and this spec leaves that set
  alone.

## Further Notes

- Rejected: keeping `updated_after` and reading each candidate's merge time from the same page. It
  works for a handful of merge requests and fails silently past the page limit, which is the failure
  this report is built to avoid; the documented filter has no such ceiling.
- The order-by field `merged_at` exists on the same endpoint, so the listing that names the merges can
  be ordered by the time it names them.
- Open questions for whoever reads tonight: was the description rewrite a deliberate backfill of the
  session index, and by which job? The block it wrote on `!265` names six agent sessions, which is
  the intended content of that block, so it may be a correct writer whose timing this spec merely
  mistook for a merge.
