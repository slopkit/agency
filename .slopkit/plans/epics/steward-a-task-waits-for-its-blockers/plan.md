---
title: A task with an open blocker waits at draft until the blocker merges
status: "status::draft"
kind: epic
spec: steward-a-task-waits-for-its-blockers
mr_iid: 446
---
# A task with an open blocker waits at draft until the blocker merges

**Outcome:** a planner leaves a task at `status::draft` while a merge request its plan names as a blocker is open, names the unmerged blockers in one comment, and hands the task to the developer once the last blocker merges, without asking a person.

**Spec:** `.slopkit/specs/steward-a-task-waits-for-its-blockers/SPEC.md`.

**Delivery shape:** medium · single-epic · three tasks · the planner's handoff wait and the relay's unblock wake joined by one blocker list in the task plan header; no new label, status, credential or job.

## Problem and evidence

Epic `!428`, "Agent webhook dispatch reads as one handler per event kind", merged at 10:07:52 on 2026-12-28. Its plan orders four tasks with a `Blocked by` column and says all four rewrite the same dispatch entry, so they ship one at a time with serial merges. The split opened `!442` to `!445` between 10:11:57 and 10:16:46, and all four planners moved their task to `status::ready` by 10:29:57.

At 10:32:36 the developer of task 4, `!445`, wrote that tasks 1, 2 and 3 had to land first and were still open. It applied `human::question`, which blocks the merge, and implemented nothing. The steward's 2026-11-27 review recorded the same ask on `!255` and named it a question a person should not have been asked.

Nothing in the handoff reads the task plan's dependency before moving the task to ready. The plan's prose says "Tasks 1, 2 and 3 must land first (MRs !442, !443 and !444)" and the next agent still has to rediscover it.

## What the epic delivers

- A task plan header carries the merge requests that block the task, as a list of numbers. The planner writes the list from the epic plan's `Blocked by` order while deepening the task plan, and the prose `Dependencies` section keeps agreeing with it.
- A planner handing a task off reads every listed blocker's state. If any blocker is open, closed without merging, or unreadable, the task stays at `status::draft`, one comment names each unmerged blocker with its state and says the task will be handed off once its blockers merge, and no person is asked. If the list is absent or empty, or every blocker has merged, the handoff moves the task to `status::ready` as today.
- Merging the last unmerged blocker of a waiting draft task wakes that task's planner with a message naming the merged blocker and saying the task is unblocked. A partial merge, a merge the task does not name, or a task without blockers wakes nobody.
- Closing a listed blocker without merging wakes the waiting task's planner to re-evaluate the order. A planner that still has an open blocker leaves the task at draft and adds no second comment; a closure that changes what the plan should do is handled as a plan change, with a person asked only when the plan cannot settle it.
- A dependency wake reaches a planner that already commented on the waiting task, and its reason is distinguishable from a label update and a nightly re-drive. A failed scan is logged and never fails the merge or close that triggered it.
- `status::blocked` remains a person's stop, no new status label exists, a waiting task carries no `human::question`, and a task already at `status::ready` is not moved back.

## Out of scope

- Cross-project blockers, blockers that are not merge requests, dependency cycles, reordering an epic's tasks, and automatic edits to an epic plan. Only merge requests in the same project are read.
- Making `status::blocked` agent-settable or adding any status label.
- Backfilling a blocker list on task merge requests already open.
- A nightly sweep for unblock wakes the merge scan missed. The merge and close scan is best-effort; a lost wake waits for a person or another wake, the same exposure the merge path already accepts for its other side effects.
- `!445`'s open `human::question` and `status::ready` label; `!442`'s missing handoff wake; `!443` and `!444`'s developer wakes; `!417`'s documenter wake; the `test-integration-main` failures listed in the spec; the nightly jobs and the hook refresh.
- Any other change to planner behaviour, the status machine, labels, credentials or schedules.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A planner leaves a task at draft while its blocker is open | — | a task plan header records its blocking merge requests, and a planner handoff with any open, closed-without-merge or unreadable blocker leaves `status::draft`, posts one comment naming each unmerged blocker and its state, and asks no person; a task with an empty or all-merged list is handed off as today; the planner's plan-writing guidance fills the list from the epic's `Blocked by` order |
| 2 | A merged last blocker wakes the waiting task's planner | 1 | merging the last unmerged blocker of a waiting draft task wakes that task's planner with a message naming the merged blocker and an unblock reason that reaches a planner that already commented; a partial, unrelated, blocker-less or already-ready task wakes nobody; a failed scan is logged and the merge still completes |
| 3 | A blocker that closes unmerged wakes the task's planner to re-evaluate | 2 | closing a listed blocker without merging wakes the waiting draft task's planner even while another blocker stays open; a planner that still has an open blocker leaves the task at draft without a second comment, and a changed order is handled as a plan change; a close with no dependent task keeps today's session wipe and answer |

Task boundaries:

- Task 1 owns the blocker list contract in the task plan header, the planner guidance for writing it, the decision over a blocker list and the states read for those merge requests, the waiting comment, and the pre-status check on the planner's handoff. It changes no relay dispatch.
- Task 2 owns the relay's merge-time scan over open draft task merge requests, the plan-header read from each merge request's own branch, the wake message and its reason, and the preflight exemption that lets the wake reach a planner that already posted on the task. It leaves close handling untouched.
- Task 3 owns the close path: waking a waiting task's planner when a listed blocker closes without merging, while keeping the existing wipe, log lines and answer for a close with no dependent task. It reuses the scan, plan read and wake seam task 2 establishes.

Why this order: task 1 is the walking skeleton. A planner can record the blocker list and leave a task waiting at draft while every blocker-less handoff stays as it is, and the header contract the relay later reads exists only after it. Task 2 closes the loop on the merge event, which is the point of the epic, and establishes the scan and wake seam at the merge path's riskiest ordering. Task 3 adds the second event on that seam, keeping the close path's own side-effect risk in its own review.

## Risks that shape the split

- **The already-posted latch swallows an unblock wake.** Preflight skips a wake when the role posted on the merge request since the last human label, human note or peer status handoff. A waiting planner has already posted its waiting comment on the dependent task, and the blocker's merge or close writes nothing on that task. Without its own exemption in the wake, the unblock wake would be skipped as a loop. Task 2 owns the exemption and prompt wording, and task 3 reuses it for the close wake. Check: a dependent task whose newest post is the planner's waiting comment still dispatches and its prompt names the blocker that merged or closed, not a human request.
- **The merge and close paths carry ordered side effects and fixed answers.** Merge clears terminal labels above the runtime guard, closes the lane issue, returns the missing-runtime error, runs the split or wipe wake and then the janitor sweep; close wipes the closed merge request's sessions and returns a dispatched count of one. The dependent scan must run only when a runtime exists, must not alter a log template, existing dispatched count or status for a merge or close with no dependent task, and must swallow its own failures. Tasks 2 and 3 own this on their event. Check: the existing webhook suites are unchanged and green, a merge or close with no dependent returns the same result and log lines, and a throwing plan read still lets the merge or close complete.
- **Plan lookup and parsing are bounded reads over branch data.** The scan walks the project's open draft task merge requests and reads each one's plan header from its own branch; the branch name is not a reliable plan path, so the plan path comes from the merge request's own files. The list and the reads need a ceiling, and a missing, malformed or unreadable plan is logged and skipped rather than retried unbounded or thrown. The header parser reads only numbers in the same project, so a malformed or foreign entry can cause no request outside the project. Task 2 owns the shared reader and task 3 reuses it. Check: a malformed or unreadable plan wakes nobody and does not fail the event; a plan on a non-conventional branch still parses; the scan stops at its ceiling and states what it skipped.
- **The existing frontmatter reader is flat-key only.** A list value must round-trip through the existing plan frontmatter reader and writer as merge request numbers while every other key and line stays byte-identical; existing plan headers with quoted `status`, `spec`, `split_from_mr_iid` and `mr_iid` load unchanged. Task 1 owns this. Check: a round-trip of a real task plan header keeps its other keys and yields the same numbers, and adding or removing the key leaves the file's other bytes alone.
- **The handoff gate must run before the status write and survive a durable replay.** The planner's only path to `status::ready` is the status tool, so the check sits on the planner's `draft → ready` edge and answers with the blocking states instead of throwing, which would invite a retry or a question. The tool runs in durable steps, so a replayed evaluation must not post a second waiting comment. Task 1 owns this. Check: an open-blocker handoff posts one comment and writes no `status::ready`, a replayed call posts no second comment, and the all-merged case moves to ready and asks no person.
- **Two surfaces read the same header.** The planner's check and the relay scan must agree on the blocker format. The planner guidance is mirrored into the operator layer and a drift test fails the suite, so the guidance changes in both copies in the same commit. Task 1 owns the contract and the guidance; tasks 2 and 3 consume the same parser. Check: the layer mirror test passes after the guidance change, and a fixture built from a real task plan's header feeds both the planner decision and the relay scan.

## Acceptance criteria

- Given a task plan whose header lists a blocker that is open, when the planner hands the task off, the merge request stays at `status::draft`, one comment names each unmerged blocker with its state (open, closed without merging, or unreadable), the comment says the task will be handed off once its blockers merge, and no `human::question` is applied.
- Given a task plan whose blockers have all merged, or whose blocker list is absent or empty, when the planner hands the task off, the merge request moves to `status::ready` as before and no person is asked.
- Given a task plan that names a blocker closed without merging, and another whose blocker state cannot be read, the planner leaves both tasks at draft and its one comment names each blocker's state.
- Given an ordered epic plan, when the planner deepens a later task plan, the task plan header lists the blocking tasks' merge requests from the epic's `Blocked by` column in the same project, and the prose `Dependencies` section agrees. When the epic has no order or an earlier task has no merge request, the list is empty and the task is handed off as today.
- Given a waiting draft task whose blockers include a merge request, when that merge request merges and no unmerged blocker remains, the relay wakes the task's planner with a message naming the merged blocker and saying the task is unblocked; the planner hands the task off and it reaches `status::ready`.
- Given a waiting draft task, when one of several blockers merges and others remain unmerged, or when an unrelated merge request merges, the relay wakes nobody. A task with no blocker list and a task already at `status::ready` are also not woken.
- Given a waiting draft task whose blocker closes without merging, the relay wakes the task's planner to re-evaluate. If another blocker is open, the planner leaves the task at draft and adds no comment; if the closure changes what the plan should do, the planner handles it as a plan change and asks a person only when the plan cannot settle it.
- Given a merge or close whose dependent scan fails to list or read a plan, the relay logs the failure, wakes nobody for that plan, and the merge or close still completes with the same result and log lines as before.
- A dependency wake reaches a planner that previously posted on the waiting task, and its dispatch reason differs from a label update and a nightly re-drive.
- No new status label is added; `status::blocked` has no agent edge; a waiting task carries no `human::question`; a task already at `status::ready` is not moved back.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass, with the suite count growing only by the new direct cases each task names.
- Task 1's direct cases cover: the handoff decision for all merged, one open, one closed without merging, one unreadable, empty and missing lists, with the waiting result naming each unmerged blocker and its state; the plan header round-trip keeping numbers and other keys unchanged; the planner handoff with an open blocker writing one comment and no `status::ready`, a replay posting no second comment, and the all-merged case moving to `status::ready` and asking no person; the existing handoff and question cases unchanged.
- Task 2's direct cases at the relay dispatch seam with injected list, plan and merge request readers cover: the last blocker's merge waking the task's planner once with the blocker named; a partial merge, an unrelated merge, a task without a list and an already-ready task waking nobody; a plan read failure logging and the merge completing; the wake carrying its own reason and reaching a planner whose newest post is its waiting comment.
- Task 3's direct cases cover: a blocker closed without merging waking the task's planner while another blocker stays open; a close with no dependent task keeping today's session wipe and answer; a failed plan read logging and the close completing.
- The existing relay webhook suite stays unchanged and green through tasks 2 and 3, and the status-machine suite stays unchanged through task 1; any assertion that has to change is a behaviour delta and stops the task.
- The layer mirror test passes after the planner guidance change, and a fixture with task 4 blocked by tasks 1, 2 and 3 asserts both the wait at draft and the single wake on the last merge.
- After the epic, a search of the status transitions shows no new edge and no new status label; a merge and a close with no dependent task produce the same dispatch log lines and counts as on the base commit.

## Open decisions

None. The spec fixes the blocker header, the waiting comment states and the wake triggers.
