---
title: A failed pipeline wakes from a CI handler you can drive alone
status: "status::draft"
kind: task
parent: janitor-webhook-dispatch-event-kind
spec: janitor-webhook-dispatch-event-kind
source_mr_iid: 428
split_from_mr_iid: 428
mr_iid: 442
---
# A failed pipeline wakes from a CI handler you can drive alone

**Outcome:** the CI event's wake decision lives in its own handler that a test can call with its merge request and pipeline readers and the consecutive-failure cap, reached through one dispatcher seam; the cap set is passed in from the wiring so every handler instance shares the process-lifetime set; the note and change paths stay as they are, and every webhook answer, log line, message and dispatched count is unchanged.
**Epic:** [Agent webhook dispatch reads as one handler per event kind](../../epics/janitor-webhook-dispatch-event-kind/plan.md), task 1 of 4. Read the epic first; it carries the state-lifetime rules and the unchanged-suite pin.
**Spec:** `.slopkit/specs/janitor-webhook-dispatch-event-kind/SPEC.md` (background only).

## Problem and evidence

`handleAgentWebhook` in `relay/server.ts` (566 lines, `:1271`–`:1836` on main `779a165e`) branches over three event kinds in one body. The CI branch (`:1489`–`:1537`) is about 50 lines: merge request and pipeline reads, the consecutive-failure cap and its single cap-wake record, the wake message, and the missing token, missing runtime and missing merge request returns. Its rule is reachable only after a signed HTTP request, project resolution and a recorded response in the 4,188-line `relay/webhook.test.ts`, so a change to when a failed pipeline wakes a role has no seam of its own to drive.

The cap set is process-lifetime module state (`ciCapNotified` in `relay/env-deps.ts:435`), shared across every handler instance `createRelayHandler` builds, including one per hosted connection. Moving it into a per-handler copy would re-arm the cap after one notification, and the HTTP suite would not catch it because its tests use the module set.

## In scope

- One dispatcher entry with today's input contract and result shape (`null`, or a dispatched count with an optional error), wired into the webhook handler and mapping an event kind to its handler; an unknown kind returns `null` with no side effect.
- A CI handler owning the merge request and pipeline reads, the consecutive-failure cap check and its cap-wake record, the wake message, and the missing token, runtime and merge request returns.
- One shared dispatch closure every handler calls: subscription-line enrichment only for an agent-mode wake that has a message, the missing-runtime rejection, and the default project path where a work item's path wins over the event's. No handler reimplements or copies it.
- The cap set is injected from the wiring as the process-lifetime set, so every handler instance shares it.
- Direct cases at the dispatcher seam with injected readers and state fakes; the existing webhook HTTP suite stays unchanged.
- The runtime-import guard that covers the route groups covers the new dispatch module for both the same-directory and subdirectory spellings, and the image copy list includes every module the server reaches.

## Out of scope

- The note branch and the reopen, close, open, update and merge branches: they stay in the dispatch body apart from its CI call going to the CI handler.
- The webhook transaction, authentication, ack, stage order, route groups, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.
- `relay/dispatch.ts` mechanisms, session lifecycle and prompt assembly.

## Risks and unknowns

- **State lifetime is behaviour.** A cap set per handler instance re-arms the cap when a second hosted connection sees the same merge request. Check: a direct case with two handler instances sharing one cap set gives one cap wake, while a different merge request keeps its own. Fallback: none; the shared set is required.
- **The return value chooses the webhook stage's log and error answer.** `null` prints the ignore line, `{ dispatched: 0 }` prints a zero count, `missingRuntime()` prints the error. Check: direct cases assert the exact return at every guard.
- **Guard order inside the CI branch is behaviour.** The cap is recorded only when the cap wake is sent. Check: a direct case drives two deliveries of the same merge request at the cap before the move, so any reordering shows up.
- **A move that leaves the old branch beside the new one leaves the old path untested.** Check: the CI branch is gone from the dispatch body in the same change, and the HTTP suite passes unchanged.

## Dependencies

None. Tasks 2, 3 and 4 build on the dispatcher seam and shared closure this task creates and rewrite the same dispatch entry, so they ship one at a time after it.

## Approach

Introduce the dispatcher seam with the CI kind alone while the note and change branches stay where they are, so the smallest branch that depends on no note-only or merge-only input establishes the seam and the shared closure at the least risk. The closure owns subscription-line enrichment, the missing-runtime rejection and the default project path so later handlers call one copy. The cap set is passed in from the server wiring, so the process-lifetime set stays one set across handler instances. Rejected: giving the CI module its own copy of the closure, which every later handler would have to be reconciled with.

## Acceptance criteria

- Given a green pipeline and given a failed pipeline, the CI handler returns the wake decision, message and dispatched count today's branch gives.
- Given a merge request whose consecutive failures reached the cap, a second delivery dispatches no second cap wake, while a different merge request still gets its own cap wake.
- Given two CI handler instances sharing one injected cap set, the cap is reached once across both; given two instances with independent sets, each arms its own.
- Given no merge request id or status, an unreadable merge request or a missing token, the CI handler returns `null`; given no runtime it returns `missingRuntime()`; given a failed pipeline list read it falls back to none.
- Given a subscribed merge request's agent wake, the message carries the subscription line; given a wake with no message or a non-agent mode, it does not; given a `projectPath` on the work item, it wins over the event's.
- Given an unknown event kind, the dispatcher returns `null` and performs no side effect.
- Every existing request to `/hooks/gitlab` and `/hooks/github` gets the same status, body, log lines, messages and dispatched count as before.
- No dispatch module imports the server module at runtime; the guard covers the new module and the image copies it.

## Proof

- `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: wake on green and on failed, cap reached, cap recorded once per MR, a second MR keeps its own cap, two handler instances sharing one cap set give one cap wake, no MR id or status returns `null`, unreadable MR returns `null`, missing token returns `null`, missing runtime returns `missingRuntime()`, failed pipeline list read falls back to none.
- A sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty; the MR names any line that differs.
- The runtime-import test covers the new module for `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after.

## Open decisions

None.
