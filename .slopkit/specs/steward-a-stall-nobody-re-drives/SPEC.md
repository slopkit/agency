---
title: A stall the report names is never re-driven
kind: spec
mr_iid: 250
---
# A stall the report names is never re-driven

Steward review, 2026-11-24 (pipeline `18437`, scheduled 02:03 UTC). Tonight's `stalled-merges` and
`cleanup-projects` jobs read first, evidence for the seven days to 2026-11-23, every open `kit::*`
merge request read, and the sessions, jobs and notes behind the four nights of the stall ledger.

## Problem Statement

The nightly report now knows which merge requests are stalled and says so every night. Nothing acts
on the answer, and the answer does not change.

Tonight, job `91007`, 02:03:31:

```text
report-stalled-merges: read=2 approved=2 pages=2 merged-since=5 closed-since=0 lanes=6 lane-findings=2 lane-unjudged=0
stalled !239 status::approved pipeline 115h
stalled !246 status::approved pipeline 32h
lane !239 status::approved documenter 115h
lane !244 status::ready developer 71h
2 work merge request(s) with a status role that never ran
issue: commented #6
```

The same two merge requests appear in issue #6 on four consecutive nights, and only the age changes:

| night | `!239` | `!244` |
|---|---|---|
| 2026-11-21 | `status::approved` documenter 43h | `status::ready` developer 23h |
| 2026-11-22 | documenter 67h | developer 23h |
| 2026-11-23 | documenter 91h | developer 47h |
| 2026-11-24 | documenter 115h | developer 71h |

Neither is waiting on a person. `!239` carries `kit::docs,status::approved` and no
`human::question`, so the documenter holds the merge. On 2026-11-19 at 06:36:57 it wrote "Merging
!239 once its pipeline is green", committed `a2823abb` at 06:52:54 to fix that pipeline, changed the
merge request description at 06:53:29, and stopped. The pipeline it was waiting on, `18093`, had
already failed 54 seconds before, in `test-integration`. Today the branch also reports
`has_conflicts: true`.

`!244` is the fix for exactly that class of stall, a red pipeline on a `kit::docs` merge request
that wakes nobody. Its developer announced the work at 02:13:32 on 2026-11-21, pushed `d25a9ea6`
("relay: wake the docs MR's merge owner when its pipeline fails") at 02:19:09, changed the
description at 03:02:52, and stopped, leaving the branch finished and its status on
`status::ready`. The change that would have woken `!239`'s documenter is sitting unmerged on a
branch three days old, and the report says so every night in the same words.

The cause is not a lost wake. The relay is edge-driven: it wakes a role when a label moves, a
person comments, or a pipeline result lands. Both sessions ended *after* their last event, having
done partial work, so no further event exists. The dispatch preflight then does the right thing for
the wrong reason: it sees the role's own note and no label change since, and skips. The nightly
keeps a level view of the board but, by design, only writes it down. The plan that built the third
question put the action out of scope in as many words: "Re-driving a lost wake. Naming the stall is
the whole of this change."

So the fleet has a reader and no actor, and every night it spends a wake on a ledger whose only
movement is the hour count.

## Solution

A nightly finding that names a role and that no person holds gets one more attempt from that role,
and the ledger says the attempt was made. After a second night in which the same re-drive changed
nothing, the line says the merge request needs a person and the fleet stops spending wakes on it.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: the reader, the label rule, the ledger and the dispatch path all exist; this adds one
  bounded action between them, plus its tests.

## User Stories

1. As the person who reads the nightly ledger, I want a lane finding to make the fleet try once
   more, so the hours stop being the only thing that changes on the page.
2. As a role agent woken by that re-drive, I want the merge request, its notes and its last attempt
   in front of me, so I can finish the handoff instead of repeating work already on the branch.
3. As a maintainer, I want a second failed attempt to name a person and give up, so a stall only a
   decision can move does not cost a wake every night.

## Implementation Decisions

- The re-drive is keyed by project, merge request, role and UTC night: one attempt per key, recorded
  in the ledger notes the report already writes, not in new stored state. A lost night or a pruned
  trace therefore cannot make the count drift.
- The action reuses the relay's dispatch path. The nightly job is not the right place to build ten
  roles' session environments, and it should not hold ten role tokens to do it. The job sends the
  findings; the relay, which already holds the credential each role needs, sends the wake.
- A candidate is exactly a finding the report already produced: the role comes from the same label
  rule, and a merge request carrying `human::question` or `status::blocked` is excluded before the
  attempt, as it is today.
- A role whose session for that merge request is `running` or `creating` is skipped for the night
  and the line says so. Re-driving into a live run is the one case that could make two agents work
  on one branch.
- The wake carries what a label-driven wake already carries: the description, the notes, the labels
  and the commits. A re-drive with a bare "continue" would ask the role to guess which of its
  half-finished steps is missing.
- The re-drive writes no status label, merges nothing, and undrafts nothing. It sends a prompt that
  a webhook could have sent, and the role's own state machine takes it from there.
- Escalation is a ledger line and a stop, not a label write. A cron that applies `human::question`
  would block merges and wake roles from a scheduled job, so the second unchanged night marks the
  merge request as needing a person and leaves the decision where a person reads it.
- The number of attempts per night is bounded, so a bad label rule cannot turn one night into
  thirty sessions.
- The job's trace line carries the action beside the finding counts, so a night that acted is
  distinguishable from a night that only read.

## Testing Decisions

- The report's existing lane fixtures are the seam. A finding must produce exactly one dispatch
  intent, a second night with an unchanged status must produce none and read as needing a person,
  and a held merge request must produce none at all.
- The relay's dispatch suite already stubs the trigger for the refused-wake cases. It is the seam
  for the wake half: one attempt per key, and a live session skips rather than prompts.
- The integration suite's lane fixture is not extended. This change is judged by the ledger and the
  job's own line, and the existing end-to-end run already proves a label-driven wake arrives.

## Out of Scope

- Merging or fixing `!239` and `!244` by hand. This gives the fleet an actor, not a backfill.
- The publish lane's trace cap and the current four-day run of timed-out publishes. That defect has
  its own merged spec and is not this one.
- `!244`'s own change, which wakes a docs merge request's owner on a red pipeline. It arrives with
  its own merge request.
- Any label write from the scheduled job, including `human::question`.
- Re-driving a `kit::spec` at `status::ready`, which waits on a person by rule.
- Why `test-integration` failed on `!239` and on `!246`. Both failed in the throwaway project's
  tester wait, which is a different reader's question.

## Further Notes

Rejected: teaching the preflight to ignore a role's own last note. That reopens the loop the skip
exists to prevent, and the fleet would prompt the same role every night forever. The bounded
re-drive is the same idea with a stop.

Rejected: a scheduler in the relay. The relay is webhook-driven and has no clock. The nightly job is
the only component that already reads the level state, and it runs once a day on the default branch.

The prior art is the documentation sweep, which already turns a level finding into exactly one
session per window. Its shape, one bounded dispatch per night with a line saying what it did, is the
shape this takes.
