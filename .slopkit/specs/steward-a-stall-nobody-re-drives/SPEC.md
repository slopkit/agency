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
the wrong reason: it sees the role's own note and no human write since, and skips. The nightly
keeps a level view of the board but, by design, only writes it down. The plan that built the third
question put the action out of scope in as many words: "Re-driving a lost wake. Naming the stall is
the whole of this change."

So the fleet has a reader and no actor, and every night it spends a wake on a ledger whose only
movement is the hour count.

## Solution

A lane finding the nightly already prints gets one wake to the role it names, once, and the ledger
line says so. Every further night on the same waiting period is a ledger line that names the merge
request as needing a person, and the fleet stops paying for it. The role that wakes sees the same
context and commits as any other wake, plus the sentence that this is a re-drive and what the
waiting period is.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: the reader, the label rule, the ledger and the dispatch path all exist; this adds one
  bounded action between them, plus its tests. Neither half ships alone: a job that names intents
  with no one to send them is dead code, and a relay route that no reader calls is unreachable.

## User Stories

1. As the person who reads the nightly ledger, I want a lane finding to make the fleet try once
   more, so the hours stop being the only thing that changes on the page.
2. As a role agent woken by that re-drive, I want the merge request, its notes and its last attempt
   in front of me, and to be told this is a re-drive and since when the work has waited, so I can
   finish the handoff instead of repeating work already on the branch or guessing which step is
   missing.
3. As a maintainer, I want a second failed attempt to name a person and give up, so a stall only a
   decision can move does not cost a wake every night.
4. As the person reading a night's trace, I want to see how many findings were re-driven, skipped
   and escalated, so a night that acted is distinguishable from a night that only read.

## Implementation Decisions

**What is a candidate.** Exactly a finding the report already produces: the role comes from the
same label rule, the age from the same clock, a merge request that names no role is not one, and
one carrying `human::question` or `status::blocked` is excluded before the attempt, as today. The
approved-and-nobody-merges half of the ledger carries no role and is not re-driven; that list is
not what this changes.

**The attempt belongs to a waiting period, not to a night.** The key is the project, the merge
request, the role, and the status clock the finding already computes — the newest `add` of the
status label the merge request still carries. Age is deliberately not part of the key: it moves
every night, so a key containing it would make every night a new stall. A handoff that removes and
re-adds the status label moves the clock, which is right — that is a different wait.

**The ledger carries the attempts.** Each attempt is recorded beside the findings it belongs to, in
the tracker that already holds them: for each key, the clock, the UTC night it was attempted and
what happened (sent, skipped and why, escalated). No new stored state, so a lost night or a pruned
run cannot make the count drift, and a reader can see the tries that happened. The record lives as
long as the tracker does: an issue closed by a clean night and opened later starts a fresh count,
which is correct because a finding that vanished means the role did write something.

**Once per night, once per waiting period.** An attempt is made at most once per key per UTC night;
a second run of the job on the same night sends nothing, so a manual re-run cannot escalate a stall
that had one attempt. A finding whose key already carries an attempt from an earlier night is
escalated instead: no dispatch, and the line says the merge request needs a person. Nothing is
attempted again for that key until the clock moves.

**A skip is not an attempt.** A role whose session for that merge request is `running` or
`creating` is skipped for the night and the line says so — re-driving into a live run is the one
case that could put two agents on one branch. The skip is not recorded as an attempt, so the night
is retried rather than counted against the merge request. Only a wake the relay accepted counts as
an attempt; a refused request (unknown token, relay unreachable, project not found) is a line in
the ledger and the trace, never a burnt escalation.

**The relay sends the wake.** The job reads level state and names findings; the relay holds each
role's credential and builds the session environment, so the job neither needs ten role tokens nor
ten roles' clone rules. The request names the project, the merge request and the role and carries
the one flag the relay's own explicit-request path already understands, so the already-posted latch
does not swallow the wake while the session context (description, notes, labels, commits) is built
exactly as for a label-driven wake. The relay re-checks the guards on arrival — a person-held
label, a live session — because the job's read is minutes old by then, and answers a refusal with
its reason.

**The prompt says why it exists.** The re-drive's message names the waiting period: the status
label, when it was set, and that this wake comes from the nightly re-drive rather than a person.
Its markers land on the merge request, since there is no comment to carry them, so a reader can see
that a role was asked again.

**Nothing else is written.** The re-drive writes no status label, merges nothing, undrafts
nothing, and never applies `human::question` from a scheduled job. Escalation is a ledger line and
a stop; the decision stays where a person reads it.

**Bounded.** A finding is one attempt, and the night's batch is capped at a small single-digit
number so one bad label rule cannot turn a night into thirty sessions. Findings past the cap get
their own line saying they were deferred, not a silent drop.

**What the job needs to act.** The relay's URL and the webhook token the group already carries for
other jobs. If either is unset the report still reads and files its ledger, and says in the trace
and on the line that it cannot act. A report that silently stopped acting would look exactly like
a quiet night.

## Testing Decisions

The lane report's existing fixtures are the seam, and every rule above is a decision the pure layer
can be handed: a finding with no attempt record produces one intent; the same finding with an
attempt from an earlier night on the same clock produces no intent and one escalation line; with an
attempt from the same night, neither; a person-held or roleless merge request produces none; a live
session produces none and says why.

The ledger's own round-trip is a test rather than a new seam: the attempt records survive a
description rewrite driven by the existing digest markers, and a description written before this
shipped is read as "no attempts" instead of as an unjudged night. The existing marker tests are the
prior art.

The relay's dispatch suite already stubs the trigger for the refused-wake cases and is the seam for
the wake half: an explicit re-drive request dispatches the named role through that stub, a
`running` or `creating` session skips instead of prompting, a bad token is refused with its reason,
and no label, description or draft write happens on any of those paths.

The integration suite's lane fixture is not extended. The observable is the job's own line and the
ledger, and the end-to-end run already proves a label-driven wake arrives; what is new here is the
decision to send one, which the fixture-level tests pin.

## Out of Scope

- Merging or fixing `!239` and `!244` by hand. This gives the fleet an actor, not a backfill; the
  first night after it ships re-drives them like any other finding.
- Changing the lane rule itself — the horizon, what counts as a role, the age arithmetic. This
  consumes findings as the report produces them.
- The publish lane's trace cap and the current four-day run of timed-out publishes. That defect has
  its own merged spec and is not this one.
- `!244`'s own change, which wakes a docs merge request's owner on a red pipeline. It arrives with
  its own merge request.
- Any label write from the scheduled job, including `human::question`.
- Re-driving a `kit::spec` at `status::ready`, which waits on a person by rule.
- Why `test-integration` failed on `!239` and on `!246`. Both failed in the throwaway project's
  tester wait, which is a different reader's question.

## Further Notes

Rejected: making the job re-add the status label so the webhook does the waking. The preflight
ignores label events written by a bot (the `human::` namespace excepted), so that write would be
dispatched and then skipped — and it is still a scheduled job writing state on a merge request to
fake a human handoff.

Rejected: teaching the preflight to ignore a role's own last note. That reopens the loop the skip
exists to prevent, and the fleet would prompt the same role every night forever. The bounded
re-drive is the same idea with a stop.

Rejected: the job calling the runtime itself. It would need each role's PAT, each role's create
environment and each role's clone rules — the relay is the only component that already has all
three.

Rejected: a scheduler in the relay. The relay is webhook-driven and has no clock. The nightly job is
the only component that already reads the level state, and it runs once a day on the default branch.

The prior art is the documentation sweep, which already turns a level finding into exactly one
session per window. Its shape, one bounded dispatch per night with a line saying what it did, is the
shape this takes.

This spec also answers the condition the lane reader's own spec left open: it deferred a re-drive
"until the runtime can tell a duplicate wake from a new one". The waiting-period key plus the
ledger's attempt record is that answer — a duplicate is a request whose key already has an attempt
for that night, and a new one is a key the ledger has never seen.

Sources for the level-read-then-act shape, and for what does not transfer from a controller that
retries in seconds, sit in [`RESEARCH.md`](RESEARCH.md).
