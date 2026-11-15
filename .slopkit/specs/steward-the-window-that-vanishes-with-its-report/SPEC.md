---
mr_iid: 228
---
# A scan window that vanishes with its report, and a plan nobody continued

Steward review, 2026-11-15 (pipeline `17696`, scheduled 02:03, sha `707fe0e7`). Everything the night
was asked to check came back clean: `stalled-merges` green in 13.8 s, `cleanup-projects` green in 90 s
with `deleted=17 failed=0`, `deploy` and `wait` green, `kit:assert-secrets` green. The steward page is
the only job that is still running, because it is waiting for this file.

## Problem Statement

### The escape check only runs while there is nothing to escape

Last night's `stalled-merges` trace is three lines:

```text
report-stalled-merges: read=0 approved=0 pages=2 merged-since=0 closed-since=0
0 approved merge request(s) with no merge step
issue: none
```

There is no `merged-with-status` line. That line is the report's check for a merge request that merged
while still carrying a `status::*` label, and tonight it did not run at all: it is gated on a scan
marker stored inside the tracker issue's description, and there is no tracker issue, because the last
run found nothing to report. The script's own comment calls this a known limit — the marker stops
advancing once the tracker closes — and this is the first night the limit cost a find. The window that
a quiet project would most need to re-check is the exact window that is thrown away.

The behaviour is not an oversight nobody wrote down. The script's suite
([`report-stalled-merges.test.ts`](../../../scripts/report-stalled-merges.test.ts)) asserts today that
the merged read is *not* attempted when no scan marker exists, with the reason given as "an unbounded
read this guard forbids". The intent is recorded; only the conclusion is wrong, because a missing marker
can widen to a bounded default instead of collapsing to nothing.

What it could not see, as of this run:

| MR | merged | still carries | successor |
|----|--------|----------------|-----------|
| `!222` A publish that fails cannot name its reason | 2026-11-14T09:02:25 | `status::draft` | none |
| `!68` a merged epic that never splits strands its whole fix | 2026-10-20T19:39:55 | `status::ready` | epic `!70` |
| `!70` A merged spec or epic cannot lose its split | 2026-10-20T20:11:04 | `status::ready` | none |

`!222` merged after the 02:03 scan on 11-14, so tonight was the first run that could have named it, and
tonight is the run that could not look.

### A merged plan whose next level was never created has no owner and no watcher

A spec or epic is an instruction to produce the next level, and the product of that instruction lives
in the repository: a plan record whose frontmatter names the spec it came from and the merge request it
split from. Reading that record is a direct question with a direct answer.

Two of the three merge requests above answer it badly.

`!68` merged 26 days ago and did split: the epic plan `durable-split-intents` carries
`spec: steward-unsplit-epics`, `source_mr_iid: 68`, `mr_iid: 70`. `!70` merged the same evening and did
not: no task plan anywhere carries `split_from_mr_iid: 70`, so the epic whose subject is "a merged spec
or epic cannot lose its split" has owed its tasks for 26 days. `!222` did not split at all: no plan
names `guardian-a-publish-that-cannot-name-its-reason`, and no other merge request mentions it, so the
publish-failure verdict has no work item behind it.

None of these is visible anywhere a person looks. They are not open merge requests, so the console does
not list them; nothing is approved, so the stall report has no candidate; and all three keep a status
label that says the opposite of what happened. Asking the same script the same night, with the same
checkout, gives the answer in one repository read.

## Solution

The nightly report answers two questions the same way it answers the others, from current state rather
than from what it happened to see last time.

Its scan has a window it always has: the marker when one exists, a bounded recent default when none
does, and one trace line naming which window it used and where it came from. And it asks the
repository, not the merge-request list, whether a merged `kit::spec` or `kit::epic` produced the next
level. Both answers land in the same tracker issue as the approved-merges stalls, under the same rule
of commenting only when the set changes.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one report, two new things it reads, no new surface and no new state to operate.

## User Stories

1. As a maintainer, I want the nightly report to re-check a bounded recent window when it has no
   marker, so that a quiet week cannot swallow a merge that left a status label behind.
2. As a maintainer, I want the report to say which window it used, so that `read=0` is a measurement
   I can trust instead of a silence I have to interpret.
3. As a maintainer, I want a merged spec or epic that produced no next level named as a stall, so that
   the failure `!70` exists to prevent cannot happen to `!70` itself unnoticed.

## Implementation Decisions

**The window is derived, never assumed.** A run has three inputs: the marker recorded by the last run
that wrote a tracker issue, the current time, and a documented default span. The window is the later of
the marker and the default span's start, capped at now; an unreadable marker is the default span plus a
line saying the marker was unreadable, never an empty read. The report prints the window, its source
(`marker` or `default`), and the count of merge requests it covered, so the trace distinguishes "checked
nothing" from "found nothing".

**One window, three reads.** The derived window is the "since" timestamp for every read that has one:
the status-escape pass, and the existing merged-since and closed-since counts. Today those two print
`0` whenever there is no marker, which reads as "nothing merged" in the same way the missing escape
line reads as "nothing escaped". They should describe the interval the run actually covered.

**The default span is a product choice, stated in one place.** Seven days: long enough to cover a merge
that happened while two nightly runs failed, short enough that a per-run cost stays small. A run that
falls back to the default says so every time; falling back is normal, and a report that hid it would be
the same silence in a new shape.

**The successor check reads the plan tree, not merge-request text.** The merge-request number is the
signal the split machinery always writes, so it is the primary match. For a merged `kit::spec`, the next
level exists when a plan record carries that spec's merge request (`source_mr_iid:` or
`split_from_mr_iid:`), or names its slug in `spec:`; the slug, where the check wants it, comes from the
spec record on the default branch, whose frontmatter already names the merge request that carried it.
For a merged `kit::epic`, the next level exists when some task plan carries that epic's merge request.
Both checks are answered from the default-branch checkout the job already has, so nothing is guessed
from a merge request's description or title.

**The successor check has its own horizon, and it is not the escape window.** An owed next level does
not stop being owed after seven days: `!70` is 26 days old. The check therefore covers merged
`kit::spec` and `kit::epic` merge requests from the last thirty days, independent of the marker, so it
re-asks the same question every night and answers it again once the work exists. Thirty days is the
product choice: long enough to catch a split lost weeks ago, short enough that the per-page read stays
small. A trace line names this horizon separately from the escape window, so the two cannot be confused
when one of them is quiet.

**A grace period, then it is a stall.** A spec or epic merged less than twelve hours ago is not a stall;
the split is allowed to be working. Past that, absence is a finding, and the issue line names the merged
merge request, its title, and the level it owes ("no epic or task plan, 26 days").

**Unreadable is its own answer.** A plan tree that cannot be read, a merge-request read that fails, or a
label-event read that fails yields a named line in the trace and in the issue body, never an empty
result. The report stays read-only about merge requests: no relabel, no comment, no merge.

**One issue, one digest.** Both new findings join the existing comparison key, so a change in the set —
not the clock — is what produces a comment, and closing still happens only when every kind of stall is
gone. The issue body gains a section per kind so a reader sees which of the three fired.

## Testing Decisions

The window derivation and the successor check are pure functions over their inputs, and they are tested
at the seam the script's suite already uses: a stubbed GitLab API and a plan-tree fixture, following
[`report-stalled-merges.test.ts`](../../../scripts/report-stalled-merges.test.ts) for the run, and
[`stall-issue.test.ts`](../../../src/integration/stall-issue.test.ts) and
[`approved-merge-latency.test.ts`](../../../src/integration/approved-merge-latency.test.ts) for the
digest and the stall record.

One existing case changes its meaning rather than its shape: the run with no scan marker now reads a
default window. It has to be rewritten to assert the window and the merged read that follows from it,
because leaving it in place would keep the old intent green. The rest is added beside it, at the same
seam, and the fixture should carry the cases the tree actually has — a spec whose epic names it, an
epic whose task names it, a spec with nothing behind it, a task that names a different merge request,
and a spec merged outside the escape window but inside the successor horizon.

The end-to-end assertion that matters most: a run with no tracker issue and no marker still prints a
window and still reports a merged request that kept a status label.

## Out of Scope

- Making the split itself durable. `!70` is that work and it is stranded; this report only makes the
  stranding visible.
- Fixing the dispatch that lost `!222`'s split, and re-splitting `!70` or `!222` by hand.
- Stripping the stale `status::*` labels from merged merge requests. `!139` covers the record that
  outlives its work; this report only names the ones it finds.
- Widening `publish-agents`' verdict, which is `!222`'s subject.
- Reading other projects. The report stays per-project, as it is today.

## Further Notes

The alternative to a default span — persist the marker outside the issue, in a variable or a file — was
rejected for this size of change: it adds state to operate and a second thing to lose, and a bounded
re-read of the recent past answers the same question with no new artifact. If the nightly cost ever
matters, the span is one constant.

The design frame is not mine: a control loop that keeps its position only in the object it writes fails
the moment that object is deleted, and Kubernetes' own API conventions say the system is level-based
rather than edge-triggered for exactly this reason. A report that re-derives its answer from current
state has no window to lose. See `RESEARCH.md` beside this file for the primary sources.

Open question, for the owner of the split lane rather than for this work: `!68` split into `!70`, and
`!70` split into nothing. If the durable-split mechanism is going to be rebuilt from `!70`, the first
thing it can prove itself against is the task set `!70` still owes.
