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

A task left at `status::draft` by task 1's handoff check has no wake when its blockers merge. The merge handler (`relay/agent-dispatch/merge.ts`) clears live-work labels above the runtime guard, closes a task's lane issue, wakes the split or epic-split scaffolder or wipes sessions, and returns a dispatched count; it never reads another merge request in the project.

Two existing mechanisms would swallow a dependency wake if it went through them unchanged:

- The dispatch closure (`relay/agent-dispatch/shared.ts`) prepends the delivery's `subscriptionLine` to any agent wake with a message, and stamps `mrNotOpenAtWake` on every wake built from an event whose change state is not `open`. For a merge event the state is `merged`, so a dependency wake sent through the closure would carry the blocker's subscription text and be marked as sent on a not-open merge request, which skips the silence retry's open-state check for the dependent task.
- The preflight latch (`src/agent-ci/preflight.ts`) skips a wake when the role already posted on the merge request and no human label, human note or peer status handoff followed. A waiting planner has already posted its waiting comment on the dependent task, and the blocker's merge writes nothing on that task. Existing reason-specific unlocks (`requestedByOperator`, `pipelineResult`, `redrive` in `src/relay/types.ts`) are the prior art for a wake that records why it is allowed through, names which explicit request unlocked it in the preflight log, and tells the role a true re-run reason instead of claiming a human wrote.

Plan lookup today follows the `mr_open_draft` branch convention (`plan/<slug>`), which is not reliable for a merge request whose plan was written on another branch. The relay's reader seams are injected functions (`src/relay/types.ts`) over a forge that already lists open changes by label, returns an MR's changed files and reads a file at a ref, so the scan can be driven by direct cases with no network.

## In scope

- On a merge request merge, after a runtime exists, a bounded scan over the project's open `kit::task` merge requests carrying `status::draft` for plans whose header lists the merged merge request as a blocker. The plan path for each candidate comes from that merge request's own changed files (exactly one task plan path under `.slopkit/plans/tasks/`), never from its branch name; the header is read from the candidate's own head ref with task 1's `blocked_by` parser.
- The merged blocker counts as merged from the event. Every other listed blocker is read once per scan from the same project, through the existing merge request reader, and a repeat in another candidate reuses that read. A wake is sent only when every listed blocker is now merged; a remaining blocker that is open, closed without merging or unreadable wakes nobody from this merge event.
- When every blocker is merged, one wake to that dependent task's planner naming the merged merge request (its number, and its title when the event carries one) and saying the task is unblocked. A partial merge, an unrelated merge by a task that does not name it, a task without a blocker list and a task already at `status::ready` wake nobody.
- The wake carries its own dispatch reason, distinct from a label update and a nightly re-drive, and reaches a planner whose newest post is its waiting comment by exempting it at the preflight latch for that reason only. The preflight log names that reason as the unlock, and the prompt's re-run line says a blocker merged and the task is unblocked rather than claiming a human write.
- The wake describes the dependent task: its own merge request id, title, URL, labels, notes and commits, built from the dependent task, with no subscription line from the blocker's delivery and no not-open marker from the blocker's merged state. Its silence retry re-reads the dependent task's open state.
- The scan has a ceiling on the open merge requests it lists and on the content reads it issues, reads only merge requests in the merge event's project, validates the plan path it reads, and logs a skip with its reason for each candidate it cannot use (no plan file or more than one plan file in the merge request's files, unreadable or missing plan, unparseable header, ceiling reached, a failed read). A list failure is logged once before any candidate; the scan swallows its own failures so the merge completes with the same result, the same dispatched count for a merge with no dependent, and the same log templates.
- The scan, plan read and wake construction sit on one reusable seam whose trigger (merged or closed) and blocking gate (every blocker merged, or the close path's wake regardless of remaining blockers) are inputs, so task 3's close path calls it without changing the merge path's gate.

## Out of scope

- Close-without-merge handling: task 3 owns it and reuses this seam.
- Any change to the planner's handoff check, blocker header parse or waiting comment rule: task 1 owns those.
- A nightly sweep for lost unblock wakes, cross-project blockers, non-merge-request blockers, cycles, epic reordering and backfill.
- A stored record of wakes already sent: no new persistence or dedupe store for redelivered merge events.
- Changes to label clearing, lane issue closure, split/epic-split wakes, janitor sweeps or the missing-runtime answer.

## Risks and unknowns

- **The already-posted latch swallows an unblock wake.** Check: a dependent task whose newest post is the planner's waiting comment still dispatches and its prompt names the blocker that merged, not a human request; a role woken for another reason with no exemption still skips as today. Fallback: carry the exemption as a wake field like `pipelineResult`, not a human flag.
- **The shared dispatch closure stamps the blocker's event context on every wake.** On a merge event the closure adds both the subscription line and `mrNotOpenAtWake`. Check: the delivered work items for the dependent wake carry the dependent task's id, title, URL and labels, no subscription line, and no not-open marker; its silence retry still re-reads the dependent task's open state and stops if it merged. Fallback: a dedicated delivery for the dependency wake (or an opt-out on the closure) instead of nulling the closure's fields after the fact.
- **The merge path carries ordered side effects and fixed answers.** Check: the existing relay webhook suite is unchanged and green; a merge with no dependent task returns the same result, dispatched count and log lines; a throwing listing or plan read still lets the merge complete. Fallback: run the scan after the existing split/wipe wake, inside its own error boundary, and only add to the dispatched count when a wake was actually sent.
- **Plan lookup and parsing are bounded reads over branch data.** Check: a malformed or unreadable plan wakes nobody and does not fail the event; a plan on a non-conventional branch still parses; the scan stops at its ceiling and states how many candidates it skipped; a candidate with zero or several task plan paths is skipped, not guessed. Fallback: skip and log rather than retry or throw.
- **Input from the plan header and from the merge request's files drives reads.** The header is branch data written by an agent, and the plan path comes from the merge request's changed files. Check: every blocker read goes to the merge event's own project with a positive integer from task 1's parser, so a malformed, negative or foreign entry causes no request and no interpolation into a path; the plan path read is a repo-relative task plan path from that merge request's own files, with traversal or absolute paths refused; skip and error logs name the candidate and reason through the shared error-text helper and never print a token or a file body.
- **One header contract with task 1.** Check: task 1's parser is imported, not copied, and a fixture built from a real task plan header feeds both the planner decision and this scan and agrees.
- **The wake reason must be distinguishable.** Check: the dispatch log (`reason=`), the preflight-unlocked line, the recorded work item and the prompt's re-run line each show the dependency reason, and it differs from a label update and a nightly re-drive.
- **A redelivered merge event can wake twice.** The exemption unlocks preflight regardless of what the planner posted since, so a GitLab redelivery before the planner posts would start a second session; the same exposure exists for the pipeline-result and operator wakes. Check: the second wake is not deduped by this change, and the task 1 handoff gate and waiting-comment rule keep a duplicate session from posting a second comment or moving the task twice. Accepted exposure.

## Dependencies

Task 1 (`steward-a-blocked-task-stays-at-draft`): its `blocked_by` parser, header contract and task plans are the input this scan reads. Task 1's merge request is still open on this branch's base; implement against its merged parser (wait for its merge or stack on its branch), never a second copy of the parse rule. Task 3 (`steward-a-closed-blocker-wakes-the-task`): reuses this task's scan, plan read, wake construction and preflight exemption, so the seam takes the trigger state and blocking gate as inputs and the merge path's all-blockers-merged rule stays on the merge handler's side of it.

## Approach

Add the dependency check to the merge handler after the runtime guard and after the handler's existing wake or wipe, keeping the existing steps, log lines and answers in their order, and put the scan, plan header read and wake construction on a reusable seam that both the merge and close paths call. The seam takes the triggering merge request, whether it merged or closed, and whether a wake requires every blocker merged; the merge path passes the all-merged gate, while task 3's close path can wake for a listed blocker regardless of what remains.

The scan lists open `kit::task` merge requests with `status::draft` in the merge event's project, caps the candidate count, and for each candidate finds its plan path from the merge request's changed files before reading the plan at that merge request's head ref. It parses the header with task 1's parser and keeps only candidates whose list names the triggering merge request. For those, it resolves every other listed blocker once through the merge request reader, reusing a read across candidates, and decides whether to wake. A candidate that fails any lookup is logged with its reason and skipped; no failure leaves the scan.

Build the wake for the dependent task's own merge request: its iid and id, its role's planner, the dependency dispatch reason, and a message naming the merged blocker and saying the task is unblocked. Deliver it without the blocker event's subscription line and not-open marker, so preflight reads the dependent task's own title, URL, labels, notes and commits and the silence retry checks the dependent task's state. Add the dependency reason to the preflight latch exemption beside the operator, pipeline and re-drive reasons, with its own re-run line and its own unlock name in the preflight log, and pass it through so the dispatch log, work item and prompt all carry the same reason.

Rejected: taking the plan path from the branch name, which fails on non-conventional branches; sending the wake through the shared closure's event enrichment; waking through a human flag or a label write (that would ask a person or invent a change); waking a dependent while another blocker is closed or unreadable on a merge event (task 3 owns closes).

## Acceptance criteria

- Given a waiting draft task whose blockers include a merge request, when that merge request merges and no unmerged blocker remains, the relay wakes the task's planner once with a message naming the merged blocker and saying the task is unblocked.
- Given that wake, its message and delivery context describe the dependent task (its id, title, URL and labels), carry no subscription line from the blocker's delivery, and carry no not-open marker from the blocker's merge; its silence retry checks the dependent task's state.
- Given a waiting draft task, one of two blockers merging with another unmerged wakes nobody; when the second merges the planner wakes once.
- Given a listed blocker that is open, closed without merging or unreadable instead of merged, a merge event wakes nobody for that task.
- Given an unrelated merge request merges, or a task with no blocker list, or a task already at `status::ready`, nobody is woken.
- Given a dependent task whose newest post is the planner's waiting comment, the dependency wake still dispatches; its dispatch reason and the preflight log's unlock name differ from a label update and a nightly re-drive, and its prompt's re-run line says a blocker merged rather than a human write.
- Given a merge whose scan fails to list merge requests or read a plan, the failure is logged, no wake is sent for that plan, and the merge completes with the same result, dispatched count and log lines as before.
- Given a plan on a non-conventional branch, it still parses from the merge request's own changed files; a candidate with no task plan path or several is skipped and logged; a malformed, unreadable or foreign blocker entry wakes nobody and causes no request outside the project; the scan stops at its ceiling and states how many candidates it skipped.
- A merge with no dependent task produces the same dispatched count and log lines as on the base commit, and no new status label or status-machine edge is added.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- Direct cases at the relay dispatch seam with injected list, plan, changed-file and merge request readers cover: the last blocker's merge waking the planner once with the blocker named; the wake's delivered work carrying the dependent task's id and title, no subscription line and no not-open marker; the planner's waiting comment as newest post still dispatching; the preflight log naming the dependency unlock and the prompt's re-run line naming the merged blocker; a partial merge, a remaining closed or unreadable blocker, an unrelated merge, a task without a list and an already-ready task waking nobody; a plan read failure logging and the merge completing; a failed listing logging once and the merge completing.
- Skip cases: a non-conventional branch whose plan is found from changed files; a candidate with no plan path and one with two; an unparseable header; a missing plan; a ceiling hit that logs the skipped count; a blocker entry outside the project's positive integers causing no reader call; a plan path outside the task plan roots causing no read.
- `git diff main..HEAD -- relay/webhook.test.ts` is empty; the existing relay webhook suite stays unchanged and green, and the status-machine suite is unchanged.
- A merge with no dependent task produces the same dispatch log lines and dispatched count as on the base commit.
- The `!428` fixture and a two-blocker fixture pass: one of two merges wakes nobody and the second wakes once.
- A fixture from a real task plan header feeds both task 1's decision and this scan and agrees, through task 1's parser rather than a copied one.

## Open decisions

None.
