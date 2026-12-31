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

A blocker can close without merging, leaving the plan's order no longer true. The close handler (`relay/agent-dispatch/close.ts`) only logs the delivery, rejects with the missing-runtime answer when no runtime exists, wipes the closed merge request's sessions with `mr_closed` and returns a dispatched count of one. It reads nothing else in the project, so the waiting task's planner is never woken and the task stays at draft until a person notices.

Task 2's merge scan and wake seam do not exist yet on this branch. When it lands, it brings three hazards the close path must not reintroduce:

- The shared dispatch closure (`relay/agent-dispatch/shared.ts`) prepends the delivery's subscription line to an agent wake with a message and stamps `mrNotOpenAtWake` on every wake built from a change event whose state is not `open`. A close event's change state is `closed`, so a dependent wake routed through that closure would carry the closed blocker's subscription text and mark the dependent task as sent on a not-open merge request, skipping the silence retry's open-state check for the dependent task.
- The preflight latch skips a wake when the role already posted on the merge request and no human label, human note or peer handoff followed. A waiting planner has already posted its waiting comment on the dependent task, and the blocker's close writes nothing on that task, so the close wake needs its own reason and latch exemption, distinct from task 2's merged wake so the prompt does not say the task is unblocked.
- The existing relay webhook suite pins the close path: the close case passes no injected forge readers, makes no network call, and expects the single Rig list call of the wipe and no session creation. A scan that defaults to a live forge read on a close with no readers wired would reach the network in that test or slow the close down.

The close path has its own ordering and answer (`{ dispatched: 1 }` after the wipe) that a merge has no equivalent of.

## In scope

- On a merge request close without merging, after a runtime exists and after the closed merge request's session wipe, a bounded scan over the project's open `kit::task` merge requests carrying `status::draft` for plans whose header lists the closed merge request as a blocker. The scan, plan path lookup, header parser and wake construction are task 2's shared seam, called with the closed trigger; no second scan or parser copy.
- The close path wakes the dependent task's planner for every candidate whose header lists the closed merge request, regardless of what any other listed blocker's state is: an open, closed-without-merging or unreadable remaining blocker must not suppress the close wake. The scan's existing ceiling, skip logging and list/read failure handling apply unchanged.
- The wake carries its own dispatch reason, distinct from a label update, a nightly re-drive and task 2's merged-unblock wake; the preflight latch exemption covers that reason so a planner whose newest post is its waiting comment still runs, the preflight log names the close reason as the unlock, and the prompt's re-run line says a listed blocker closed without merging and the task's order may need re-evaluating.
- The close wake describes the dependent task with its own id, title, URL, labels, notes and commits, names the closed blocker (number, and title when the event carries one), and carries no subscription line and no not-open marker taken from the closed blocker; its silence retry re-reads the dependent task's open state.
- A planner woken by a close still holding an open blocker leaves the task at `status::draft`; if its newest waiting comment already names the same blocker states, no second comment is posted, and if the closed blocker's state differs from that comment, task 1's rule posts exactly one updated comment naming the closed state and every remaining unmerged blocker. A closure that changes what the plan should do is handled as a plan change (the planner edits the plan or blocker list and then hands off); a person is asked only when the plan cannot settle the choice.
- A close with no dependent task keeps today's wipe, entry log line, no extra wake and dispatched count of one. The scan runs inside its own error boundary so a failed listing, plan read or wake never prevents the wipe or changes the close's result; the missing-runtime path still returns before the wipe and the scan.
- A close event whose change reports a merged state or a non-null `merged_at` is not a close without merging and sends no close wake; only a close that left the merge request unmerged triggers one.
- The scan's reader inputs stay optional injected functions on the close dispatch slice; the server wiring supplies them from the project's forge client, and when they are absent no scan and no extra read happens.

## Out of scope

- The merge path's scan and wake: task 2 owns them and this task reuses them.
- The planner's handoff decision, header parser and waiting comment rule: task 1 owns them.
- The closed merge request's session wipe, the close handler's entry log line and the missing-runtime answer.
- Changes to label clearing, lane issue closure, split/epic-split wakes, janitor sweeps or a nightly sweep for lost close wakes.
- Cross-project or non-merge-request blockers, dependency cycles, epic reordering and backfill.

## Risks and unknowns

- **The close path has a fixed answer and fixed log lines, and the unchanged close test has no forge readers.** Check: a close with no dependent task keeps the wipe, the entry log line, the single Rig list call and the dispatched count of one; `git diff main..HEAD -- relay/webhook.test.ts` is empty and the suite is green; a close whose readers are not wired performs no extra read. Fallback: run the scan only after the existing wipe, inside its own error boundary, with readers optional so the unwired test path skips it and production wiring supplies them.
- **The wake must not be swallowed by the already-posted latch or stamped with the blocker's context.** On a close event the shared closure would add the blocker's subscription line and the not-open marker. Check: a dependent task whose newest post is its waiting comment still dispatches on the close; its delivered work carries the dependent task's own id, title, URL and labels, no subscription line and no not-open marker; its silence retry checks the dependent task's open state. Fallback: reuse task 2's dependent delivery path unchanged; pass the closed trigger's own reason and re-run line through it.
- **The close gate is not the merge gate.** A merge wakes only when every listed blocker has merged; a close wakes when the closing merge request is listed, even while another blocker is open, closed or unreadable. Check: a task listing the closed merge request and another open blocker still receives the close wake; a task listing an unreadable other blocker still receives it; a close of a merge request the task does not list wakes nobody. Fallback: none; the gate is a seam input and the close path passes the wake-regardless value.
- **A close event for a merged merge request must not read as closed without merging.** Check: a close event whose change has `state: "merged"` or a non-null `merged_at` sends no close wake, and task 2's merge path remains the only wake for a merge. Fallback: reuse the merge handler's existing merged-state test before choosing the closed trigger.
- **A planning re-evaluation must not post duplicate waiting comments or ask a person for an order the plan settles.** Check: with the planner's newest waiting comment naming the same blocker states, a follow-up handoff adds no comment; when the closed blocker's state differs from that comment, exactly one updated comment names the closed state and any remaining unmerged blockers; a plan change that removes or reorders the closed blocker hands off once its blockers are merged; no `human::question` is posted unless the plan cannot settle the choice. Fallback: none; the cross-session rule is task 1's and the planner flow is the agent's ordinary reasoning.
- **A failed read must not fail the close or wake the wrong task, and the seam must stay one copy.** Check: a throwing list read, plan read or changed-file read logs and the close still returns dispatched count one when no wake was sent; a malformed, unreadable, unparseable or foreign plan wakes nobody; a candidate with no task plan path or several is skipped and logged; the ceiling logs how many candidates it skipped; a blocker entry that is zero, negative, non-numeric or outside the event's project causes no request; both merge and close calls go through one seam with only trigger and gate differing. Fallback: skip and log, never throw; import task 1's parser and task 2's seam rather than copying either.
- **The close wake must carry no credential or plan body into logs.** The plan header and plan path are branch data authored by an agent. Check: skip and error logs name the candidate merge request and reason through the shared error-text helper, never a token, request header or plan body; every blocker read goes to the close event's own project. Fallback: none.
- **A redelivered close event can wake twice.** Like task 2's merge wake, the latch exemption unlocks preflight regardless of what the planner posted since, so a GitLab redelivery before the planner posts starts a second session. Check: this change adds no dedupe store; the second session is handled by task 1's gate and waiting-comment rule, which posts no duplicate comment and moves the task at most once. Accepted exposure.

## Dependencies

Task 2 (`steward-a-merged-last-blocker-wakes-the-task`): its scan, plan path lookup, header read, dependent delivery and preflight exemption are reused here; its seam takes the trigger and blocking gate as inputs and task 3 passes the closed trigger and wake-regardless gate. If task 2's merge request is not yet merged, build on its seam interface on its branch rather than copying the scan. Task 1 (`steward-a-blocked-task-stays-at-draft`): its `blocked_by` parser and cross-session waiting comment rule govern the scan's header read and the planner's follow-up handoff.

## Approach

Call task 2's dependency-wake seam from the close handler after the existing runtime guard and after the wipe, passing the closed trigger and the wake-regardless gate, and wrap the call in its own error boundary so the close keeps its wipe, log lines and answer. The seam already lists open draft task merge requests in the event's project, resolves each candidate's plan from its own changed files and reads the header with task 1's parser; for a close it wakes each candidate naming the closed merge request without requiring the remaining blockers to be merged, and it should not need to resolve other blockers at all for that gate. The wake uses the dependent task's own delivery context, never the shared closure's event enrichment.

Give the closed trigger its own dispatch reason, preflight unlock name and re-run line beside task 2's merged trigger, so the dispatch log, work item, preflight log and prompt distinguish a closure from a merge, a label update and a nightly re-drive. The prompt says the blocker closed without merging and the task's order may need re-evaluating; the planner then either leaves the order as it is (task 1's gate holds the task at draft and dedupes the waiting comment) or changes the plan and hands off, asking a person only when the plan cannot settle the choice.

Rejected: a second scan in the close handler (it would drift from task 2's ceiling and path rules); running the scan before the wipe or without an error boundary (a slow or failing read would change the close's answer); waking only when every remaining blocker is merged (a closure matters most when another blocker stays open); sending the wake through the shared closure's event enrichment (subscription line and not-open marker from the closed blocker).

## Acceptance criteria

- Given a waiting `status::draft` task whose plan header lists a blocker that closes without merging, when the close event is handled, then the relay wakes that task's planner once even while another listed blocker is open, closed without merging or unreadable; the wake's dispatch reason differs from a label update, a nightly re-drive and task 2's merged-unblock wake.
- Given that wake, its message names the closed merge request (its number, and its title when the event carries it), says it closed without merging and the task's order may need re-evaluating, and does not claim the task is unblocked; its delivery describes the dependent task with its own id, title, URL, labels, notes and commits, carries no subscription line from the blocker's delivery and no not-open marker from the blocker's closed state, and its silence retry checks the dependent task's open state.
- Given a planner whose newest post on the dependent task is its waiting comment, when the close wake arrives, then it still dispatches, the preflight log names the close reason as the unlock, and the prompt's re-run line says a listed blocker closed without merging rather than claiming a human wrote.
- Given the planner's newest waiting comment already names the same blocker states, when the close-woken planner tries the handoff again, then the task stays at `status::draft` and no second comment is posted; given the closed blocker's state differs from the newest waiting comment, exactly one updated comment names the closed state and every remaining unmerged blocker.
- Given the closure changes what the plan should do, when the planner edits the plan or blocker list and runs the handoff, then the task moves to `status::ready` once its listed blockers are merged or the list is emptied, with one handoff and no duplicate waiting comment; the relay itself posts no `human::question` and asks no person, and a person is asked only when the plan cannot settle the choice.
- Given a close with no dependent task, then the closed merge request's sessions are wiped, the entry log line is unchanged, no extra wake is sent, the Rig session listing is unchanged and the dispatched count is one; a close whose readers are not wired performs no scan and no extra read.
- Given a close whose scan fails to list merge requests, locate or read a plan, or read changed files, then the failure is logged, nobody is woken for that plan, any other valid dependent is still woken, and the close completes with the same wipe and log lines as before.
- Given a close of a merge request that no waiting draft task lists, or a waiting task without a blocker list, or a task already at `status::ready`, then nobody is woken.
- Given a close event whose change reports a merged state or a non-null `merged_at`, then it is not treated as a close without merging and sends no close wake.
- Given one closed blocker listed by two waiting draft tasks, then both planners are woken within the shared scan ceiling; when the ceiling is reached, the skipped candidates are counted in the log and no wake is sent for them.
- Given a candidate plan with no task plan path or several, an unparseable header, a malformed or foreign blocker entry, or a plan path outside the task plan roots, then that candidate is skipped, no request leaves the event's project, and no log line prints a token or plan body.
- A close wake adds no new status label or status-machine edge, never moves a task at `status::ready` back, and leaves a closed merge request's own status label alone.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- Direct cases at the relay dispatch seam with injected list, plan, changed-file and merge request readers cover: a close without merge waking the planner of a waiting draft task while another blocker stays open; another blocker closed or unreadable still waking; the wake naming the closed blocker and asking for re-evaluation rather than saying unblocked; the delivered work carrying the dependent task's own id, title, URL and labels, no subscription line and no not-open marker; a planner whose newest post is its waiting comment still dispatching with the preflight unlock log naming the close reason and the prompt's re-run line naming the closure; two waiting tasks woken by one close; an unrelated close, a blocker-less task and an already-ready task waking nobody; a close with no dependent task keeping the existing wipe, log line and count; a failed list read, plan read and changed-file read each logging while the close completes; a merged-state close event sending no close wake.
- Handoff follow-up cases through task 1's gate cover: the same-state waiting comment adding no comment; the closed state differing from the newest waiting comment producing exactly one updated comment naming the closed state and the remaining unmerged blocker; a plan change that empties the blocker list handing off to `status::ready` with no person asked; no `human::question` posted by the relay.
- Skip and input cases cover: a candidate with no plan path and one with several; an unparseable header; a missing or unreadable plan; a ceiling hit logging the skipped count; a blocker entry outside the project's positive integers causing no reader call; a plan path with traversal or an absolute path causing no read; logs carrying no token and no plan body.
- `git diff main..HEAD -- relay/webhook.test.ts` is empty; the existing "on MR close wipes sessions" and "leaves a closed MR's status alone" cases are unchanged and green, including the single Rig list call.
- A close with no dependent task produces the same dispatch log lines and dispatched count as on the base commit.
- One shared scan seam serves both merge and close: the merge cases from task 2 and the close cases here drive the same seam with only the trigger and blocking gate differing, and a search of the diff shows no second blocker scan or header parser.
- The `blocked_by` fixture from task 1 feeds the close scan through task 1's parser, and the two agree on what names the closed merge request.

## Open decisions

None.
