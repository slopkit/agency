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
**Spec:** [SPEC.md](../../../specs/janitor-webhook-dispatch-event-kind/SPEC.md), user stories 3 and 4 (background only).

## Problem and evidence

`handleAgentWebhook` in `relay/server.ts` (566 lines, `:1271`–`:1836` on main `779a165e`) branches over three event kinds in one body. The CI branch (`:1489`–`:1537`) is about 50 lines: merge request and pipeline reads, the consecutive-failure cap and its single cap-wake record, the wake message, and the missing token, missing runtime and missing merge request returns. Its rule is reachable only after a signed HTTP request, project resolution and a recorded response in the 4,188-line `relay/webhook.test.ts`, so a change to when a failed pipeline wakes a role has no seam of its own to drive.

The cap set is process-lifetime module state (`ciCapNotified` in `relay/env-deps.ts:435`), shared across every handler instance `createRelayHandler` builds, including one per hosted connection. Moving it into a per-handler copy would re-arm the cap after one notification, and the HTTP suite would not catch it because its tests use the module set.

## In scope

- One dispatcher entry with today's input contract and result shape (`null`, or a dispatched count with an optional error), wired into the webhook handler and mapping an event kind to its handler; an unknown kind returns `null` with no side effect.
- A CI handler owning the merge request and pipeline reads, the consecutive-failure cap check and its cap-wake record, the wake message, and the missing token, runtime and merge request returns.
- One shared dispatch closure every handler calls: subscription-line enrichment only for an agent-mode wake that has a message, the missing-runtime rejection, and the default project path where a work item's path wins over the event's. No handler reimplements or copies it.
- The cap set is injected from the wiring as the process-lifetime set, so every handler instance shares it.
- Direct cases at the dispatcher seam with injected readers, cap sets and a dispatch sink, callable without a signed request or project resolution; the existing webhook HTTP suite stays unchanged.
- The runtime-import guard that covers the route groups covers the new dispatch module for both the same-directory and subdirectory spellings, and the image copy list includes every module the server reaches.

## Out of scope

- The note branch and the reopen, close, open, update and merge branches: they stay in the dispatch body apart from its CI call going to the CI handler.
- The webhook transaction, authentication, ack, stage order, route groups, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.
- `relay/dispatch.ts` mechanisms, session lifecycle and prompt assembly.

## Risks and unknowns

- **State lifetime is behaviour.** A cap set per handler instance re-arms the cap when a second hosted connection sees the same merge request. Check: a direct case with two handler instances sharing one cap set gives one cap wake, while a different merge request keeps its own. Fallback: none; the shared set is required.
- **Direct cases must not share the module cap set.** A suite that imports or clears `ciCapNotified` leaks state between cases and hides the lifetime rule it is meant to pin. Check: direct cases inject their own set per case, and the wiring still passes the one module set so the HTTP suite and hosted connections share it. Fallback: none.
- **The return value chooses the webhook stage's log and error answer.** `null` prints the ignore line, `{ dispatched: 0 }` prints a zero count, `missingRuntime()` prints the error, and a rejected promise prints only the error message. Check: direct cases assert the exact return at every guard. Fallback: none.
- **The runtime check is a return and happens before the reads.** Today the CI branch returns `missingRuntime()` without calling either reader, and without a token it returns `null` without calling either reader. If deferring the check to the shared closure lets a read run first, or turns the return into a rejection, both the return and the read count change. Check: direct cases with no runtime and with no token assert the return and zero reader calls. Fallback: none; the guard stays a return at the top of the handler and the closure's rejection covers only the dispatch call.
- **Guard order inside the CI branch is behaviour.** The cap entry is added only after the wake decision passes, only when the reason is the cap wake, and before the dispatch call; a failed dispatch still leaves the entry recorded, as today. Check: direct cases drive a merge request to the cap twice, drive a non-cap wake, and fail the dispatch on a cap wake. Fallback: none.
- **Default readers keep today's call shape.** When the wiring injects no reader, the CI branch uses the default merge request and pipeline readers exactly as it does now, without threading the handler's env into them. Check: the unchanged HTTP suite covers the default wiring and direct cases inject readers. Fallback: keep today's default calls unchanged.
- **A move that leaves the old branch beside the new one leaves the old path untested.** Check: the CI branch is gone from the dispatch body in the same change, and the HTTP suite passes unchanged.

## Dependencies

None. Tasks 2, 3 and 4 build on the dispatcher seam and shared closure this task creates and rewrite the same dispatch entry, so they ship one at a time after it.

## Approach

Introduce the dispatcher seam with the CI kind alone while the note and change branches stay where they are, so the smallest branch that depends on no note-only or merge-only input establishes the seam and the shared closure at the least risk. The dispatcher builds the shared closure once from the shared inputs and hands each handler only its slice plus the closure; a handler owns its decisions and the closure owns enrichment, the missing-runtime rejection and the project path fallback, so later handlers call one copy. The dispatcher and the handlers are importable and callable with injected readers, cap set and dispatch sink, and the server module only wires them. The cap set is passed in from the server wiring, so the process-lifetime set stays one set across handler instances. Rejected: giving the CI module its own copy of the closure, which every later handler would have to be reconciled with.

## Acceptance criteria

- Given a CI event handed straight to the dispatcher with injected readers, a cap set and a dispatch sink, the handler returns the wake decision, message and dispatched count today's branch gives without a signed request or project resolution.
- Given a green pipeline and given a failed pipeline, the CI handler wakes the role today's branch wakes with the same reason and message.
- Given a merge request whose consecutive failures reached the cap, a second delivery dispatches no second cap wake, while a different merge request still gets its own cap wake. A non-wake decision and a wake that is not the cap wake record no cap entry; a cap wake records it before the dispatch call, so a failed dispatch still leaves it recorded.
- Given two CI handler instances sharing one injected cap set, the cap is reached once across both; given two instances with independent sets, each arms its own.
- Given no merge request id or status, a merge request read returning nothing, or a missing token, the CI handler returns `null` and calls no reader; given no runtime it returns `missingRuntime()` and calls no reader.
- Given a failed pipeline list read, the handler treats it as no failures; a rejected merge request read still fails the delivery as it does today.
- Given a subscribed merge request's agent wake, the message carries the subscription line; given a wake with no message or a non-agent mode, it does not; given a `projectPath` on the work item, it wins over the event's.
- Given an unknown event kind, the dispatcher returns `null` and performs no side effect.
- Every existing request to `/hooks/gitlab` and `/hooks/github` gets the same status, body, log lines, messages and dispatched count as before.
- No dispatch module imports the server module at runtime; the guard covers the new module and the image copies it.

## Proof

- `git diff main..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: wake on green and on failed; cap reached; cap recorded once per MR; a second MR keeps its own cap; a non-cap wake records nothing; a cap wake records the entry even when the dispatch fails; two handler instances sharing one cap set give one cap wake; no MR id or status returns `null` with no reader call; merge request read returning nothing returns `null`; missing token returns `null` with no reader call; missing runtime returns `missingRuntime()` with no reader call; failed pipeline list read falls back to none; rejected merge request read rejects. Direct cases inject their own cap sets.
- A sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty; the MR names any line that differs.
- The runtime-import test covers the new module for `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after.

## Open decisions

None.
