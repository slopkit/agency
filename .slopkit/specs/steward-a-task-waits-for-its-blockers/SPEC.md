---
title: A task with an open blocker waits at draft until the blocker merges
kind: spec
---
# A task with an open blocker waits at draft until the blocker merges

Steward review, 2026-12-28 (pipeline `23987`, started 10:08:17Z, sha `c6b8b338`). Pipeline `23987`
is the main push whose `steward-review` job started at 10:40:51; it has no `stalled-merges` or
`cleanup-projects` job, so the 02:03 maintenance pipeline `23798` was read first. Its
`stalled-merges` job (`128128`) was green: `read=1 approved=1 pages=2 merged-since=18 closed-since=1
lanes=4 lane-findings=3 lane-unjudged=0`, naming `!407 status::approved tester 22h`, `!411
status::in-progress developer 16h` and `!414 status::ready-for-review reviewer 13h`; it drove all
three (`driven=3 skipped=0 escalated=0 deferred=0 refused=0 already=0`), and all three merged by
02:31. Its `cleanup-projects` job (`128127`) was green: `archived=0 failed=0 skipped=0` (0 of 32
older than three days) and `deleted=0 failed=0 skipped=0` (0 of 30 archived older than three days).
Jobs are at `https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

## Problem Statement

At 10:07:52 on 2026-12-28 the `kit::epic` merge request `!428`, "Agent webhook dispatch reads as one
handler per event kind", merged. Its
[epic plan](../../../.slopkit/plans/epics/janitor-webhook-dispatch-event-kind/plan.md) orders its
four tasks with a `Blocked by` column (task 2 by task 1, task 3 by task 2, task 4 by task 3) and
says "All four tasks rewrite the same dispatch entry. Ship one at a time with serial merges." The
epic split opened four draft task merge requests between 10:11:57 and 10:16:46: `!442`, `!443`,
`!444` and `!445`.

All four planners then handed their task to the developer within thirteen minutes: `status::ready`
was added at 10:17:09 (`!442`), 10:20:21 (`!443`), 10:20:49 (`!444`) and 10:29:57 (`!445`), each by
`bot-planner` and each removing `status::draft`. At 10:32:36 the developer for `!445`, task 4 of 4,
wrote on the merge request:

> !445 is task 4 of 4 of the webhook-dispatch epic, and its plan (Dependencies) says tasks 1, 2 and
> 3 must land first ... All three are still open at status::ready ... There is no agent-side
> "blocked on dependency" state I can set, so I have not started implementing.

That question applied `human::question` at 10:32:31 and left `!445` at `status::ready` and draft. The
[task plan](https://gitlab.techtailors.net/slopkit/agency/-/blob/plan/an-mr-merge-close-or-reopen-leaves-its-own-handler/.slopkit/plans/tasks/an-mr-merge-close-or-reopen-leaves-its-own-handler/plan.md)
for `!445` says: "Tasks 1, 2 and 3 must land first (MRs !442, !443 and !444) ... All four tasks
rewrite the same dispatch entry, so they ship one at a time with serial merges."

The cost is a person asked to settle an order the plan already fixed, on a task that cannot start,
while the other three tasks rewrite the same dispatch entry and would conflict if they started
together. It is not the first time: the steward's 2026-11-27 review recorded `!255` asking a human
about a cross-task dependency and listed it as a question a person should not have been asked.

The task's developer session (`agents/developer/kit-mr-5228-developer`: 90 batches, 10 tool calls,
1 submission, 0 errors) spent its turn on the question and implemented nothing. The planner
sessions for the four tasks (`agents/planner/kit-mr-5225-planner` to `kit-mr-5228-planner`) each
finished cleanly. Nothing in the handoff stops a planner from handing a task to a developer while
its blockers are open.

Current agent practice puts the dependency in the task model rather than in prose the next agent
must rediscover. Claude Code's agent teams documentation says: "A task can also depend on other
tasks and shows as blocked in the task list until they're completed" and "when a teammate completes
a task that other tasks depend on, it unblocks the dependent tasks without any action from you"
([Orchestrate teams of Claude Code sessions](https://code.claude.com/docs/en/agent-teams), read
2026-12-28). Anthropic's [Building effective agents](https://www.anthropic.com/research/building-effective-agents)
describes prompt chaining as a sequence where each step processes the previous one, and limits
parallelization to independent subtasks ("Sectioning: Breaking a task into independent subtasks run
in parallel").

## Solution

A task whose plan names a blocking merge request that has not merged stays at `status::draft`,
with one comment naming the blockers that have not merged. The planner neither hands it to a
developer nor asks a person. When the last blocker merges, the planner is woken and hands the task
off. If a blocker closes without merging, the planner is woken to re-evaluate the order. A task
with no blockers is handed off as today.

## Delivery shape

- Size: medium
- Shape: single-epic
- Rationale: one behaviour across two agent surfaces — the planner's handoff check in the planning
  flow and the relay's wake on a blocker's merge or close, joined by the task plan header's
  blocker list. No new label, status, credential or job.

## User Stories

1. As the planner of a task whose blockers have not merged, I want to leave the task at
   `status::draft` and name those blockers in one comment, so I do not hand a developer work that
   cannot start and do not ask a person to settle an order the epic plan already settled.
2. As a developer, I want to receive a task only after its declared blockers have merged, so I do
   not discover an open dependency after my session starts or rewrite the same code as another open
   merge request.
3. As a maintainer of an epic whose tasks are ordered, I want the next blocked task handed off when
   its last blocker merges, so the serial order holds without a nightly sweep or a person.
4. As the planner woken when a blocker closes without merging, I want to re-evaluate the task's
   order and plan, so a blocker that will never merge does not leave the task in draft forever.

## Implementation Decisions

- A task plan's header carries its blocking merge requests as a list of merge request numbers
  (`blocked_by`): one flat comma-separated line such as `blocked_by: 442,443`. An absent key or an
  empty value means no blockers. A present non-empty value that is not that list, including a YAML
  block list, is unparseable. The planner writes the list while deepening the plan, taking the tasks
  named in the epic plan's `Blocked by` cell for that task and resolving each to its merge request
  in the same project. Tasks open in the epic's order, so every named blocking task already has a
  merge request when a later task's planner runs. When the epic has no order or a named blocking
  task has no merge request, the list is empty and the task is handed off as today.
- The handoff check runs before every agent move on the `draft → ready` edge (planner, scaffolder
  and janitor); a person's console approval skips it, and a merge request without a blocker list
  moves as before. It reads the state of every merge request in the list. If any is not merged or
  the header list is unparseable, the move is refused and the merge request stays at
  `status::draft`: one comment names each blocker that has not merged with its state (open, closed
  without merging, or unreadable) or reports the list as unreadable, and says the task will be
  handed off once its blockers merge; no person is asked. An unreadable blocker counts as not
  merged. If every listed blocker is merged, the move to `status::ready` proceeds as today. A
  blocker closed without merging keeps the task at draft; because the planner is already planning
  the task, it re-evaluates the plan's order and asks a person only if the plan cannot settle it.
- One waiting comment covers a wait, not one session. When a later planner session tries the handoff
  again (a close wake, a nightly re-drive or a human note), the check compares the newest planner
  note on the task: when it already names the same blockers and states, no second comment is posted;
  when a blocker state changed, one new comment names the new states.
- On a merge request merge, the relay looks for open `status::draft` task merge requests in the same
  project whose plan header lists the merged merge request as a blocker. When a dependent task's
  every blocker is now merged, the relay wakes that task's planner with a message that names the
  merged blocker and says the task is unblocked. When a listed blocker closes without merging, the
  relay wakes the planner directly because the plan's order may no longer hold. A merge request with
  no dependent task wakes nobody. The scan is bounded to the project's open draft task merge
  requests and is best-effort: an unreadable plan or a failed read is logged and does not fail the
  merge, the same way the merge path treats its other side effects.
- The status move stays the only handoff path: the developer is never woken for a task whose
  blockers are open; the planner wakes the developer by setting `status::ready` after the blockers
  merge. The dependency wake records its own dispatch reason so it is distinguishable from a label
  update and a nightly re-drive.
- No new status label. `status::draft` is the existing state for work not yet handed off, and
  `status::blocked` stays a person's stop that no agent sets or clears. A waiting task carries no
  `human::question`.
- The task plan header is the one machine-readable blocker list; the prose `Dependencies` section
  stays for the human reader. The planner keeps the two in step when it deepens the plan.
- If the planner woken by a merge finds all blockers merged, it hands off in that session. If the
  planner woken by a closure still has an open blocker, it leaves the task at draft and adds no new
  waiting comment, through the one-comment rule above; if the closure changes what the plan should
  do, the planner handles that as a plan change and asks a person only if the plan cannot settle it.
- A task already at `status::ready` is not moved back to draft by this change. The check applies to
  the next agent `draft → ready` move.

## Testing Decisions

- The handoff rule is a pure decision over a blocker list and the states read for those merge
  requests. Cases cover all merged, one open, one closed, an unreadable blocker, an absent list, an
  empty list and a present unparseable list (including a YAML block list); the waiting result names
  each blocker that has not merged with its state and reports an unparseable list as unreadable.
  The plan header round-trips the blocker list through the existing plan frontmatter reader and
  writer, keeping the list as numbers and leaving the other keys unchanged.
- The handoff gets one case with an open blocker and one with every blocker merged, on the existing
  planning flow with a fake merge request reader: the open case writes one comment and no
  `status::ready` move, and the merged case moves to `status::ready` and asks no person. A fresh
  session call whose newest planner note already names the same blockers and states posts no second
  comment, a changed blocker state posts one updated comment, each agent role on the
  `draft → ready` edge runs the check, and a person's console approval moves an open-blocker task
  to ready. The existing handoff and question cases stay unchanged.
- The relay's merge and close path gets direct cases at its existing dispatch seam: a merged blocker
  wakes the planner of a dependent draft task when it was the last blocker, and the wake describes
  the dependent task (its title, URL and labels) with no subscription line and no not-open marker
  from the blocker's delivery; a partial merge wakes nobody; a task whose blocker list does not name
  the merged merge request is not woken; a task without a blocker list is not woken; a blocker
  closed without merging wakes the planner; a plan read that fails wakes nobody and the merge still
  completes; a task at `status::ready` is not woken. Prior art is the relay's direct merge request
  dispatch cases and the janitor sweep's reader for open merge requests; the new scans use the same
  injected list and read functions, so no test needs GitLab or a network.
- The plan header fixtures follow today's real shape: the epic plan's `Blocked by` column and the
  task plan's `Dependencies` section name the same edge. One fixture follows the `!428` epic, where
  task 4's `Blocked by` cell names task 3 alone, so its header lists task 3's merge request and
  asserts both the wait at draft and the single wake on that merge; a two-blocker fixture proves
  that one of two merges wakes nobody and the second wakes once.

## Out of Scope

- The four task merge requests from `!428` (`!442` to `!445`), which have since merged, and the
  incidents recorded against them: `!445`'s `human::question`, `!442`'s missing handoff wake, and
  `!443` and `!444`'s developer wakes. They are evidence, not live work; this change governs the
  next handoff.
- `!417`'s documenter wake: at 10:50:27 the dispatch failed with `trigger failed
  name=agency-102-417-documenter status=524` while the task was at `status::testing-done` and
  mergeable on green pipeline `23986`. Its own finding.
- `test-integration-main` failures on `main`: pipeline `23953` failed at 10:01 at `[9] Waiting for
  bot-developer` after 900 s (`129400`), pipeline `23811` failed at 03:09 at `[6] Creating kit::spec
  MR` with `400 source_branch does not exist` (`128234`), and pipeline `23747` failed at 23:51 at
  `[6]` waiting for the description write after 180 s (`127607`). Their own finding.
- Cross-project blockers, blockers that are not merge requests, dependency cycles, reordering tasks
  and automatic changes to an epic's plan. Only blocking merge requests in the same project are
  checked.
- Making `status::blocked` agent-settable or adding a new status label.
- Backfilling the blocker list on task merge requests already opened.
- The 05:03 hook refresh and the other nightly jobs; the 02:03 run was green apart from the lanes
  named above.

## Further Notes

- Rejected alternative: leave the developer to discover the open dependency and ask a human, as
  happened on `!445`. That asks a person to repeat the plan, spends a developer session, and sets
  `human::question`, which blocks a merge until a person answers.
- Rejected alternative: use `status::blocked`. The workflow defines that label as a person's stop,
  with no agent edge in either direction; an agent setting it would erase the difference between "a
  person stopped this" and "the plan says not yet".
- Rejected alternative: parse the prose `Dependencies` section at handoff time. Different runs write
  the plan and an LLM reads it each time; a header list makes the check mechanical and testable, and
  the prose stays as the explanation for the reader.
- Rejected alternative: open only the unblocked task merge requests at split time and open the
  others later. Open draft merge requests are visible, carry their plans and allow early review; a
  separate "open the next task" message would be another delivery that can be lost.
- The wait adds no new lane, so the nightly `stalled-merges` report keeps its meaning: it names a
  role expected to act on a status and did not. A task at draft with an open blocker is not a
  stalled lane. Once the planner sets `status::ready` after the last merge, the existing lane checks
  apply unchanged.
- Accepted risk: the merge-time wake is best-effort, and no nightly lane reports a `status::draft`
  task whose blockers have all merged. If the scan misses a dependent (a failed listing, an
  unreadable plan file), the task waits until a person or another wake names it. That is the same
  exposure the merge path already accepts for its other side effects; a sweep for lost unblock wakes
  is out of scope.
- Research read on 2026-12-28: [Orchestrate teams of Claude Code
  sessions](https://code.claude.com/docs/en/agent-teams) (task dependencies, automatic unblocking,
  sequential work for same-file edits and many dependencies), [Building effective
  agents](https://www.anthropic.com/research/building-effective-agents) (prompt chaining for
  sequential steps and parallelization only for independent subtasks), and the Claude Code [tools
  reference](https://code.claude.com/docs/en/tools-reference) (`TaskUpdate` updates task status and
  dependencies). `RESEARCH.md` in this directory holds the quoted passages.
