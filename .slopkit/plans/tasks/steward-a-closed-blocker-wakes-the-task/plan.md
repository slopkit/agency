---
title: A blocker that closes without merging wakes the task's planner
status: "status::draft"
kind: task
parent: steward-a-task-waits-for-its-blockers
spec: steward-a-task-waits-for-its-blockers
source_mr_iid: 446
split_from_mr_iid: 446
mr_iid: 470
---
# A blocker that closes without merging wakes the task's planner

**Outcome:** closing a listed blocker without merging wakes the waiting draft task's planner to re-evaluate the order, even while another blocker stays open, through the scan and wake seam task 2 establishes and with task 1's cross-session comment rule holding; a close with no dependent task keeps today's session wipe, log lines and dispatched count of one.
**Spec:** [SPEC.md](../../../specs/steward-a-task-waits-for-its-blockers/SPEC.md), Implementation Decisions and Testing Decisions.
**Epic:** [A task with an open blocker waits at draft until the blocker merges](../../epics/steward-a-task-waits-for-its-blockers/plan.md), task 3 of 3. Read the epic first; it carries the close-path risk and the risk list tasks 2 and 3 share.

## Problem and evidence

A blocker can close without merging, leaving the plan's order no longer true. The close handler (`relay/agent-dispatch/close.ts`) only wipes the closed merge request's sessions with `mr_closed` and returns a dispatched count of one. It reads nothing else in the project, so the waiting task's planner is never woken and the task stays at draft until a person notices.

Task 2's merge scan and wake seam do not exist yet at the point this task plans from, and the close path has its own fixed answer and side effects: it stops at `missingRuntime()` and returns `{ dispatched: 1 }`, and its log lines are asserted by the existing suite.

## In scope

- On a merge request close without merge, a bounded scan over the project's open `status::draft` task merge requests for plans whose header lists the closed merge request as a blocker, waking that task's planner even while another listed blocker stays open.
- The wake reuses task 2's scan, plan header read, dependent-task delivery context and preflight exemption, and its dispatch reason distinguishes it from a label update and a nightly re-drive.
- A planner that still has an open blocker leaves the task at `status::draft` and adds no second waiting comment when its existing waiting comment already names the same blocker states; a closure that changes what the plan should do is handled as a plan change, with a person asked only when the plan cannot settle it.
- A close with no dependent task keeps today's session wipe, log lines and answer; a failed list or plan read is logged and never fails the close.

## Out of scope

- The merge path's scan and wake: task 2 owns them and this task reuses them.
- The planner's handoff decision, header parser and waiting comment rule: task 1 owns them.
- Changes to the wipe behaviour for the closed merge request itself, or to handoff moves into other statuses.
- A nightly sweep, cross-project or non-merge-request blockers, cycles and epic reordering.

## Risks and unknowns

- **The close path has a fixed answer and fixed log lines.** The existing webhook suite asserts them. Check: a close with no dependent task keeps the wipe, the log lines and the dispatched count of one; the existing relay webhook suite is unchanged and green. Fallback: run the scan after the existing wipe and answer path, only when a runtime exists, and never alter the no-dependent return.
- **The wake must not be swallowed by the already-posted latch or stamped with the blocker's context.** Check: a dependent task whose newest post is its waiting comment still dispatches on the close, its prompt names the dependent task and the closed blocker with no blocker subscription line and no not-open marker. Fallback: reuse task 2's wake construction unchanged.
- **A planning re-evaluation must not post duplicate waiting comments.** Check: with the planner's existing waiting comment naming the same blocker states, a follow-up handoff adds no comment; a state change posts exactly one updated comment through task 1's rule. Fallback: none; the cross-session rule is task 1's.
- **A failed read must not fail the close or wake the wrong task.** Check: a throwing plan read logs and the close still completes; a malformed, unreadable or foreign plan wakes nobody.
- **The scan must be bounded and reuse task 2's version.** A second copy of the scan would drift. Check: one shared scan seam serves merge and close, and its ceiling and skip logging apply to close too.

## Dependencies

Task 2 (`steward-a-merged-last-blocker-wakes-the-task`): its scan, plan header read, wake construction and preflight exemption are reused here. Task 1 (`steward-a-blocked-task-stays-at-draft`): its cross-session waiting comment rule governs the planner's follow-up handoff.

## Approach

Add the dependency scan to the close handler after the runtime guard, keeping the existing wipe, log lines and answer for a close with no dependent task. Make the shared dependency-wake seam from task 2 parameterise the triggering state (merged or closed) so the wake message names what happened and the dependent task is described from its own merge request. Leave the planner's re-evaluation to the existing planner flow: the wake says a blocker closed without merging and the plan may need re-evaluating, and the handoff gate from task 1 keeps the task at draft without a new waiting comment while blockers remain open. Rejected: duplicating task 2's scan in the close handler, or changing the close handler's wipe-and-return shape.

## Acceptance criteria

- Given a waiting draft task whose listed blocker closes without merging, the relay wakes the task's planner to re-evaluate, even while another listed blocker remains open, with a dispatch reason distinct from a label update and a nightly re-drive.
- Given that wake, it reaches a planner whose newest post is its waiting comment, describes the dependent task with its own title, URL and labels, and carries no blocker subscription line and no not-open marker.
- Given the planner's existing waiting comment names the same blocker states, the follow-up handoff adds no new comment; given a changed blocker state, one updated comment names it.
- Given a planner woken by the close still has an open blocker and leaves the order as it is, the task stays at `status::draft` and adds no second waiting comment; a closure that changes the plan is handled as a plan change, asking a person only when the plan cannot settle it.
- Given a close with no dependent task, the closed merge request's sessions are wiped, the log lines and dispatched count of one are unchanged, and no extra wake is sent.
- Given a close whose scan fails to list merge requests or read a plan, the failure is logged, nobody is woken for that plan, and the close completes with the same result as before.
- Given a blocker-less waiting task or a task already at `status::ready`, a close wakes nobody.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- Direct cases at the relay dispatch seam with injected list, plan and merge request readers cover: a blocker closed without merging waking the planner while another blocker stays open; the wake describing the dependent task with no subscription line and no not-open marker; the planner's existing waiting comment leading to no new comment on the follow-up handoff; a close with no dependent task keeping today's wipe and answer; a failed plan read logging and the close completing.
- `git diff main..HEAD -- relay/webhook.test.ts` is empty; the existing relay webhook suite stays unchanged and green.
- A close with no dependent task produces the same dispatch log lines and dispatched count as on the base commit.
- Report that one scan seam serves both merge and close (no duplicated scan).

## Open decisions

None.
