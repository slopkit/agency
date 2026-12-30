---
title: Merging the last blocker wakes the waiting task's planner
status: "status::draft"
kind: task
parent: steward-a-task-waits-for-its-blockers
spec: steward-a-task-waits-for-its-blockers
source_mr_iid: 446
split_from_mr_iid: 446
mr_iid: 469
---
# Merging the last blocker wakes the waiting task's planner

**Outcome:** merging the last unmerged blocker of a waiting draft task wakes that task's planner with a message naming the merged blocker and saying the task is unblocked, reached through a wake reason that overrides the already-posted latch and describes the dependent task with its own title, URL, labels and notes; a partial, unrelated or blocker-less merge, or a task already at ready, wakes nobody, and a failed scan is logged without failing the merge.
**Spec:** [SPEC.md](../../../specs/steward-a-task-waits-for-its-blockers/SPEC.md), Implementation Decisions and Testing Decisions.
**Epic:** [A task with an open blocker waits at draft until the blocker merges](../../epics/steward-a-task-waits-for-its-blockers/plan.md), task 2 of 3. Read the epic first; it carries the risk list on the dispatch closure and the merge path's ordered side effects.

## Problem and evidence

A task left at `status::draft` by task 1's handoff check has no wake when its blockers merge. The merge handler (`relay/agent-dispatch/merge.ts`) clears labels, closes the lane issue, wakes the split/epic-split scaffolder or wipes sessions, and returns; it never reads other merge requests in the project.

Two existing mechanisms would swallow a dependency wake if it went through them unchanged. The dispatch closure (`relay/agent-dispatch/shared.ts`) prepends the delivery's `subscriptionLine` and sets `mrNotOpenAtWake` from the event's own merge request, which for a merge is the blocker that just merged or closed. The preflight latch (`src/agent-ci/preflight.ts`) skips a wake when the role already posted on the merge request since the last human write; a waiting planner has already posted its waiting comment on the dependent task. Existing reason-specific unlocks (`requestedByOperator`, `pipelineResult`, `redrive` in `src/relay/types.ts`) are the prior art for a wake that records why it is allowed through and reaches the role without pretending a person wrote.

## In scope

- On a merge request merge, a bounded scan over the project's open `status::draft` task merge requests for plans whose header lists the merged merge request as a blocker, reading each plan header from that merge request's own branch with the plan path taken from the merge request's own files, not the branch name.
- When every blocker of a dependent task is now merged, one wake to that task's planner, naming the merged blocker and saying the task is unblocked; a partial merge, a merge naming no dependent task, a task without a blocker list and a task already at `status::ready` wake nobody.
- The wake carries its own dispatch reason, distinct from a label update and a nightly re-drive, and reaches a planner whose newest post is its waiting comment by exempting it at the preflight latch.
- The wake describes the dependent task: its title, URL, labels and notes, with no subscription line taken from the blocker's delivery and no not-open marker taken from the blocker's merge or closed state.
- The scan runs only when a runtime exists, has a ceiling on the open merge requests and the reads, reads only merge requests in the same project, logs a missing, malformed or unreadable plan and skips it, and swallows its own failures so the merge still completes with the same result, dispatched count for a merge with no dependent task, and log templates.

## Out of scope

- Close-without-merge handling: task 3 owns it and reuses this scan, plan read and wake seam.
- Any change to the planner's handoff check, blocker header parse or waiting comment rule: task 1 owns those.
- A nightly sweep for lost unblock wakes, cross-project blockers, non-merge-request blockers, cycles, epic reordering and backfill.
- Changes to label clearing, lane issue closure, split/epic-split wakes, janitor sweeps or the missing-runtime answer.

## Risks and unknowns

- **The already-posted latch swallows an unblock wake.** Check: a dependent task whose newest post is the planner's waiting comment still dispatches and its prompt names the blocker that merged, not a human request; a role with no exemption for this reason still skips as today. Fallback: carry the exemption as a wake field like `pipelineResult`, not a human flag.
- **The shared dispatch closure stamps the blocker's event context on every wake.** Check: the dependent wake's prompt and work item carry the dependent task's title, URL and labels, no blocker subscription line, and no `mrNotOpenAtWake` marker; the silence retry's open-state check still behaves for that wake.
- **The merge path carries ordered side effects and fixed answers.** Check: the existing relay webhook suite is unchanged and green; a merge with no dependent task returns the same result and log lines; a throwing plan read still lets the merge complete. Fallback: wrap the whole scan so its error is logged, never rethrown.
- **Plan lookup and parsing are bounded reads over branch data.** Check: a malformed or unreadable plan wakes nobody and does not fail the event; a plan on a non-conventional branch still parses; the scan stops at its ceiling and states what it skipped; a foreign or malformed number causes no request outside the project.
- **One header contract with task 1.** Check: the parser from task 1 is reused, and a fixture built from a real task plan header feeds both the planner decision and this scan.
- **The wake reason must be distinguishable.** Check: the dispatch log and work item show a reason different from a label update and a nightly re-drive.

## Dependencies

Task 1 (`steward-a-blocked-task-stays-at-draft`): its header parser, blocker contract and task plans are the input this scan reads. None of task 1's code changes to the relay; it lands first because the header contract exists only after it.

## Approach

Add the dependency check to the merge handler after the runtime guard, keeping the handler's existing steps and answers in their order, and put the scan, plan header read and wake construction on a reusable seam so task 3's close path calls the same code. Read the dependent task's own merge request and notes for the wake instead of the blocker's delivery context, and give the wake its own reason and preflight exemption rather than reusing a human or nightly flag. Bound the open merge request list and log skips with their reason. Rejected: relying on the branch name for the plan path, or waking through the shared closure's event enrichment, which stamps the blocker's context on the dependent.

## Acceptance criteria

- Given a waiting draft task whose blockers include a merge request, when that merge request merges and no unmerged blocker remains, the relay wakes the task's planner once with a message naming the merged blocker and saying the task is unblocked.
- Given that wake, its message and delivery context describe the dependent task (its title, URL and labels), carry no subscription line from the blocker's delivery, and carry no not-open marker from the blocker's merge.
- Given a waiting draft task, one of two blockers merging with another unmerged wakes nobody; when the second merges the planner wakes once.
- Given an unrelated merge request merges, or a task with no blocker list, or a task already at `status::ready`, nobody is woken.
- Given a dependent task whose newest post is the planner's waiting comment, the dependency wake still dispatches, and its dispatch reason differs from a label update and a nightly re-drive.
- Given a merge or close whose scan fails to list merge requests or read a plan, the failure is logged, no wake is sent for that plan, and the merge completes with the same result and log lines as before.
- Given a plan on a non-conventional branch, it still parses from the merge request's own files; a malformed, unreadable or foreign blocker entry wakes nobody and causes no request outside the project; the scan stops at its ceiling and states what it skipped.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- Direct cases at the relay dispatch seam with injected list, plan and merge request readers cover: the last blocker's merge waking the planner once with the blocker named; the wake's message and context describing the dependent task with no subscription line and no not-open marker; a partial merge, an unrelated merge, a task without a list and an already-ready task waking nobody; a plan read failure logging and the merge completing; a wake reaching a planner whose newest post is its waiting comment.
- `git diff main..HEAD -- relay/webhook.test.ts` is empty; the existing relay webhook suite stays unchanged and green.
- A merge with no dependent task produces the same dispatch log lines and dispatched count as on the base commit.
- The `!428` fixture and a two-blocker fixture pass: one of two merges wakes nobody and the second wakes once.
- A fixture from a real task plan header feeds both task 1's decision and this scan and agrees.

## Open decisions

None.
