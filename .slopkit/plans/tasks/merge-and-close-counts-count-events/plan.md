---
title: The nightly count counts merge and close events, names them, and distrusts impossible arithmetic
status: "status::draft"
kind: task
spec: steward-a-merge-count-that-counts-writes
mr_iid: 288
---
# The nightly count counts merge and close events, names them, and refuses arithmetic it cannot believe

**Outcome:** the nightly `stalled-merges` report counts merge requests merged or closed inside its
window by the time of the event, prints those counts with the merge requests behind them, and keeps
the tracker open — naming the contradiction — when the two counts exceed the previous scan. A
description rewrite on a merge request merged three weeks ago changes no count.

**Spec:** `.slopkit/specs/steward-a-merge-count-that-counts-writes/SPEC.md`. Delivery shape:
tiny, single task, retyped in place, so this MR is the implementation and there is no spec merge.

## Problem and evidence

`scripts/report-stalled-merges.ts` asks GitLab `state=merged&updated_after=<marker>` and reads
`x-total` as a merge count, and derives closures as `all - opened - merged - locked` over the same
`updated_after` reads. `updated_at` moves for reasons other than state, so the count is a record-edit
count.

Measured tonight against this project (project 102, marker `2026-12-08T02:04:08.246Z` from issue
[#6](https://gitlab.techtailors.net/slopkit/agency/-/issues/6)):

```text
state=merged&merged_after=<marker>    X-Total: 0
state=merged&updated_after=<marker>   X-Total: 4   !265 !248 !245 !168
state=all&updated_after=<marker>      X-Total: 5
state=closed&updated_after=<marker>   X-Total: 0
```

The four carry `merged_at` between 2026-11-10 and 2026-11-28 and an `updated_at` of 2026-12-09T02:13Z
— the session-index description write runs again every night, so this is not a one-off: every night
from now on a description write re-dates four old merges into the window.

Issue #6 records what that costs: `<!-- scanned:1 at:2026-12-09T02:04:08.246Z -->` beside
`merged:4`. The close decision in `src/integration/stall-issue.ts` computes
`floor = scanned - mergedSince - closedSince` = `1 - 4 - 0` = `-3`, and closes when tonight's scan is
not smaller than the floor. Any scan clears `-3`, including one that read nothing, so the guard that
keeps the tracker open on a broken read is disarmed by an edit on an old record — while `!272` still
sits on `status::deploy-approved`. The closure count has the same defect from the other side: a
closed record whose description was edited lands in `all`, in none of the narrower reads, and is
counted as a fresh closure.

The tracker also states the numbers alone, so a reader cannot check them from the issue: building the
table above meant re-running the API by hand.

## In scope

1. **Merges are counted by merge time.** A merge request counts as merged when its `merged_at` is at
   or after the recorded scan's `at` and it is merged now. The read is the documented
   `state=merged&merged_after=` listing, ordered by `merged_at`, so the count and the names come from
   the same response.
2. **Closures are counted by close time.** Candidates come from `state=closed&updated_after=<at>` (no
   close-date filter exists on this API) and count only when their `closed_at` is inside the window. A
   candidate carrying no `closed_at`, or one a host returns as merged, is not counted, so a host whose
   `closed` state also includes merges cannot subtract the same merge twice.
3. **A bounded read says so.** Both walks stop at a page budget. A count that stopped early is a
   lower bound: printed as `merged-since=4+` / `closed-since=100+`, marked as a bound in the
   description, and used as one — a lower bound can only raise the floor, which keeps the tracker
   open.
4. **The counts carry their names.** Each counted merge request is named in the trace with its iid and
   event time, and recorded in the description beside the two numbers (`merged:<iid>@<at>`,
   `closed:<iid>@<at>`), so a reader checks the tally in the issue. The record is compared like the
   merged-with-status list: it moves the description, never the thread.
5. **Impossible arithmetic is a failed read.** When `merged + closed` exceeds the previous scan, a run
   with nothing to report keeps the issue open and states that the arithmetic contradicts the last
   scan. That check runs before the floor, which a negative value can never fail. Below it, the floor
   keeps its current shape.
6. **The trace distinguishes none from unknown.** The summary line keeps `merged-since=` and
   `closed-since=`; a bound or an unreadable count is visible in it.
7. **The four `x-total` reads and the `all - opened - merged - locked` subtraction are deleted**, with
   their tests, not left beside the new counts for a future caller to reach for.
8. **The prose that describes the old arithmetic is corrected** in `docs/maintenance-checks.md` — the
   paragraph that names the four one-row reads and `state=closed` as deliberately unused is wrong
   after this. That is this MR's documentation step, not a separate task.

## Out of scope

- The `merged-with-status` listing's `updated_after` read. It changes no count and no close decision.
- Who wrote sixteen description rewrites, and any change to that writer.
- `!287` (nine orphaned merge lanes) and `!282` (publish failure, unnamed red `main`).
- A per-merge latency metric, and any new report question.
- The integration suite and the relay: this is one nightly script and its sink.

## Risks and unknowns

1. **The contradiction check fires on genuine bursts.** The counts are project-wide; the recorded scan
   counts only approval-labelled open merge requests, so six merges against a last scan of two is
   indistinguishable from a broken read. The issue stays open with the finding until a stall run
   rewrites the marker. Accepted by the spec. Check: a fixture with two merges and a recorded scan of
   one keeps the issue open and names the arithmetic; the fallback is a comment on the tracker, not a
   wider tolerance.
2. **The window creeps when the tracker stays open.** The marker's `at` only moves on a description
   write, so a tracker kept open by the floor compares against an older and older window and its
   accumulated merges can eventually trip the contradiction check. Check: a fixture with an old marker
   and no merge since it still closes normally, so the creep adds no second way to be stuck forever.
3. **Timestamp comparison by string is wrong at the boundary.** GitLab answers `…18.878Z`; a marker
   may be `…08Z`. Lexicographically `08Z` sorts after `08.246Z`, so a string compare drops an event
   exactly on the boundary. Check: a fixture with a merge at exactly `at` and one at `at` minus 1 ms;
   compare parsed instants.
4. **A merge list longer than the page budget hides a contradiction.** A lower bound understates both
   the contradiction test and the floor, so the failure mode is the one that keeps the tracker open a
   night too long, never one closed on a short read. Check: the bound fixture asserts the guard uses
   the printed number.
5. **Removing the old count methods touches `client.ts` callers.** A grep for both names must come back
   empty after the change, including comments that cite them.

## Dependencies

None. Nothing else must land first; `!287` and `!282` are separate lanes and this task does not
depend on either.

## Approach

The read stays in the script and the decision stays in the sink. The script owns the window (it
already reads the tracker first for the marker) and produces one value per count — how many, which
merge requests with which times, and whether it stopped at a bound — instead of two bare numbers. The
sink keeps `stall-issue.ts` free of I/O and gains only formatting for the names and the contradiction
branch ahead of the floor.

The merge listing is the documented filter, not a page of `updated_after` candidates filtered in
memory: the in-memory filter works until the candidate page fills and then silently undercounts,
which is the failure this report exists to avoid. The closure read has no such filter available, so
it takes candidates and filters on `closed_at`, with the page budget as its stated ceiling.

Rejected: keeping `x-total` for the count and listing separately for the names. The two would
disagree under paging, and a count nobody can enumerate is what this task removes.

## Acceptance criteria

- Given a tracker whose last scan is `2026-12-08T02:04:08.246Z` and four merge requests whose
  `updated_at` is inside that window and whose `merged_at` is in November, the run reports zero merges,
  names no merge, and the description no longer claims four.
- A merge request merged inside the window is counted once and named with its merge time, in the
  trace and in the description.
- A merge request closed inside the window is counted once and named with its close time; a closed
  merge request whose description changed inside the window but whose close time is outside it is
  counted zero times.
- A merge exactly at the window's start counts as inside; one a millisecond before it does not.
- When a count stopped at its page budget, the trace and the description mark it a lower bound, and the
  close decision subtracts no more than that number.
- Given nothing to report and `merged + closed` greater than the previous scan, the tracker stays open,
  states that the arithmetic contradicts the last scan, and is not closed; the run still exits 0.
- Given nothing to report and the arithmetic consistent, behaviour is unchanged: a scan at least the
  floor closes the tracker, a scan below it keeps it open and says why, and a tracker without a
  recorded scan closes nothing.
- A count whose read fails reports zero, logs the failure, and leaves the job green.
- Stalls, lanes, the re-drive ledger, the merged-with-status list, the issue title, the mentions and
  the comment policy are unchanged.
- No request the report makes names `updated_after` for merges or closures, and no code path computes
  a subtraction across `all`, `opened`, `merged`, `locked`.
- The maintenance page's paragraph on the close guard describes the reads this code makes.

## Proof

- `npm test` green, `npm run check:types` and `npm run lint` green under Node 26, as CI runs them.
- The report's stubbed-GitLab seam carries the three fixtures: tonight replayed (`merged-since=0`, no
  named merge, description without `merged:4`), a genuine merge inside the window (counted, named,
  closes a tracker one scan smaller), and the contradiction (kept open, arithmetic in the reason).
  The fixture asserts the URLs asked: `merged_after` present, no `state=merged&updated_after`, no
  `state=all&updated_after`. The existing fixtures that assert the four-read closure arithmetic are
  replaced, not left passing beside it.
- Sink cases: bound marker in the description and in the trace, event exactly at the boundary and one
  millisecond before, and the unchanged below-floor and no-marker paths.
- The live measurements in this plan were taken tonight with `curl` against project 102 and are the
  evidence that the filter answers 0 where `updated_after` answers 4; re-run them after the change and
  paste the two numbers.
- After merge, the next 02:03 `stalled-merges` run prints `merged-since=` a count of real events and
  names them, and issue #6's description no longer records `merged:4` for a window with no merge. If a
  merge lands before that run, that merge request is the one named, with its merge time. The main
  pipeline cannot be produced from this branch, so the plan does not pretend to prove it here.

## Open decisions

None. The spec settles the reads, the counting rule, the naming, and the contradiction behaviour; the
page budget and the marker shapes are implementation detail the developer owns.
