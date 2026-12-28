---
title: A comment, mention or issue summon wakes from a note handler
status: "status::draft"
kind: task
parent: janitor-webhook-dispatch-event-kind
spec: janitor-webhook-dispatch-event-kind
source_mr_iid: 428
split_from_mr_iid: 428
mr_iid: 443
---
# A comment, mention or issue summon wakes from a note handler

**Outcome:** the note event's dispatch reads as its own handler receiving only what it reads, with its write check, bot drop versus operator request by user id, question clearing on a human reply, previous-note read and role resolution, GitHub lane adoption through the shared label-wake gate, issue summon and the per-role loop; direct cases cover each gate, their order and the returns; HTTP behaviour is unchanged.
**Epic:** [Agent webhook dispatch reads as one handler per event kind](../../epics/janitor-webhook-dispatch-event-kind/plan.md), task 2 of 4. Read the epic first; it carries the state-lifetime rules and the unchanged-suite pin.
**Spec:** `.slopkit/specs/janitor-webhook-dispatch-event-kind/SPEC.md` (background only).

## Problem and evidence

After task 1 the dispatcher seam and the shared closure exist, but the note event is still a branch of roughly 160 lines inside `handleAgentWebhook` (`relay/server.ts:1327`–`:1487` on main `779a165e`), beside the CI and change branches that share one 20-field context. The gates that decide who may wake a role — the bot drop, the operator exception by numeric user id, the question clear before dispatch, the previous-author read, and GitHub lane adoption through the label-wake gate — are only observable through a signed webhook request in `relay/webhook.test.ts`.

The label-wake gate is created once per handler instance (`createRelayHandler` builds it with `createLabelWakeGate` at `relay/server.ts:744`), shared across deliveries and by the note, open and update handlers. Rebuilding it inside the note handler would re-arm the coalesce window so a GitHub label state could wake twice, and the HTTP suite would not catch it because it drives one delivery at a time.

## In scope

- A note handler called from the existing dispatcher, owning the write check, the bot drop versus operator request decided by user id, question clearing on a human reply, previous-note read and role resolution, GitHub lane adoption admitting through the label-wake gate, issue summon without a merge request, and the per-role dispatch loop.
- The label-wake gate the note handler receives is the one instance the wiring builds and the one later open and update handlers receive.
- Helpers used only by the note path sit beside the handler that uses them.
- The old note branch is deleted from the dispatch body in the same change; the note handler calls the shared dispatch closure rather than restating it.
- Direct cases at the dispatcher seam with injected readers, writers and state fakes; the webhook HTTP suite unchanged; the runtime-import guard and image copy list cover the new module.

## Out of scope

- The label-update, open, reopen, close and merge rules (tasks 3 and 4).
- The dispatcher seam, the shared closure and the cap injection (task 1, already landed).
- The webhook transaction, authentication, ack and stage order; the routes, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.

## Risks and unknowns

- **The early returns are a security decision.** A bot note naming no role returns `null` before the runtime check and before any `/user` read; an operator request is decided by user id (`isOperatorActor`), never by username, and dispatches only the named non-operator roles. Check: direct cases for a bot note naming no role making no identity read, and an operator-id request waking only the named role.
- **Question clearing ordering among human replies.** A person's reply on a merge request holding `human::question` clears the label before the note wake, and a failed clear still dispatches; an operator note leaves the question open. Check: direct cases for the clear-then-dispatch order, the failing clear, and the operator note that keeps the question.
- **The gate instance is shared, not rebuilt.** Two deliveries settling on one label state dispatch once, and a note that adopts lane labels admits the adopted state so the label-update delivery that follows dispatches nobody. Check: direct cases against the one wiring-built gate instance.
- **Returns differ at each guard.** `null`, `{ dispatched: 0 }` and `missingRuntime()` each produce a different webhook answer. Check: direct cases assert the exact return at every gate.
- **No assertion is weakened or deleted.** Check: `relay/webhook.test.ts` diff against main is empty.

## Dependencies

Task 1, "A failed pipeline wakes from a CI handler you can drive alone", must land first: it owns the dispatcher seam, the shared dispatch closure and the injected process-lifetime cap set, and both tasks rewrite the same dispatch entry, so they ship one at a time.

## Approach

Give the note handler only its slice of inputs from the server wiring, including the label-wake gate instance the wiring already builds, so lane adoption and the later open and update handlers share one coalesce window. Delete the old note branch in the same change so no untested second path remains, and keep note-only helpers beside the handler that uses them. Rejected: building the gate inside the note handler, which would give the note and label paths two coalesce windows.

## Acceptance criteria

- Given a system note or a note without write access, the note handler returns `null` and dispatches nobody.
- Given a bot note naming no role, the handler returns `null` before any runtime check or identity read; given a bot note naming a role written by the operator's user id, only the named non-operator roles dispatch.
- Given a person's reply on a merge request holding `human::question`, the question clears before the note wake, and a failed clear still dispatches; given an operator note, the question stays open.
- Given a previous note by the operator, the previous author is skipped for that request.
- Given a person's GitHub note that adopts lane labels, the gate admits the adopted state and the label-update delivery that follows on that state dispatches nobody; given a failed lane write, the failure is logged and no dispatch follows from the adoption.
- Given an issue summon without a merge request, the summon still dispatches; given a note naming no role, the return is a dispatched count of 0.
- Given no runtime, the handler returns `missingRuntime()` at the point today's branch does.
- Note events get the same status, body, log lines, messages and dispatched count as before, and no other event kind changes.
- No dispatch module imports the server module at runtime; the guard covers the new module and the image copies it.

## Proof

- `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: system note ignored; no write access ignored; bot note dropped before the runtime check and before any identity read; operator request by id dispatches only the named non-operator roles; human reply clears the question then dispatches (a failed clear still dispatches); operator note leaves the question open; previous author skipped for an operator; GitHub lane adoption admits through the gate and a failed write is logged; issue summon without an MR; no role returns dispatched 0.
- A sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty; the MR names any line that differs.
- The runtime-import test covers the new module for `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after.

## Open decisions

None.
