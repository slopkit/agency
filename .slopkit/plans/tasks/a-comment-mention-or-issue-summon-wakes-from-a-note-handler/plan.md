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

**Outcome:** a maintainer can change or test how a comment, mention or issue summon wakes a role in one note handler, and every wake it produces today stays the same.
**Epic:** [Agent webhook dispatch reads as one handler per event kind](../../epics/janitor-webhook-dispatch-event-kind/plan.md), task 2 of 4. Read the epic first; it carries the state-lifetime rules and the unchanged-suite pin.
**Spec:** [SPEC.md](../../../specs/janitor-webhook-dispatch-event-kind/SPEC.md) (background only).

## Problem and evidence

On main `779a165e` the note event is still a branch of roughly 160 lines inside `handleAgentWebhook` (`relay/server.ts:1327`–`:1487`), beside the CI and change branches that share one 20-field context. The gates that decide who may wake a role — system and write checks, the bot drop, the operator exception by numeric user id, question clearing before dispatch, the previous-author read, GitHub lane adoption and issue summon — are only observable through a signed webhook request in `relay/webhook.test.ts`.

The label-wake gate is created once per handler instance (`createRelayHandler` builds it with `createLabelWakeGate` at `relay/server.ts:744`), shared across deliveries and by the note, open and update handlers. Rebuilding it inside the note handler would re-arm the coalesce window so a GitHub label state could wake twice, and the HTTP suite would not catch it because it drives one delivery at a time.

## In scope

- A note handler called from the existing dispatcher, owning the write check, the bot drop versus operator request decided by user id, question clearing on a human reply, previous-note read and role resolution, GitHub lane adoption admitting through the label-wake gate, issue summon without a merge request, and the per-role dispatch loop.
- The label-wake gate the note handler receives is the one instance the wiring builds and the one later open and update handlers receive.
- Helpers used only by the note path sit beside the handler that uses them.
- The old note branch is deleted from the dispatch body in the same change; the note handler calls the shared dispatch closure rather than restating it.
- Direct cases at the dispatcher seam with injected readers, writers and state fakes; the webhook HTTP suite unchanged; the runtime-import guard and image copy list cover the new module.

## Out of scope

- The label-update, open, reopen, close and merge rules (tasks 3 and 4).
- The dispatcher seam, the shared closure and the cap injection (task 1; this branch is based on main before it lands).
- The webhook transaction, authentication, ack and stage order; the routes, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.

## Risks and unknowns

- **The early returns are a security decision.** A bot note naming no role, or naming only the operator, returns `null` before the runtime check and before any operator identity read or previous-note read. The operator exception is decided by user id (`isOperatorActor`), never by username, and dispatches only the named non-operator roles. A machine actor bypasses the human write check and then meets the bot gate. Check: direct cases for zero identity reads and zero previous-note reads on a dropped bot note, and an operator-id request waking only the named role. Fallback: keep today's gate order and stop if a case cannot preserve it.
- **Question clearing ordering among human replies.** A person's reply on a merge request holding `human::question` clears the label before the note wake, and a failed clear is logged and still dispatches; an operator note leaves the question open and does not write labels. Check: direct cases for the clear-then-dispatch order, the failing clear, and the operator note that keeps the question. Fallback: keep the clear best-effort and dispatch unchanged.
- **The gate instance is shared, not rebuilt.** Two deliveries settling on one lane label state dispatch once, and a note that adopts lane labels admits the adopted state so the label-update delivery that follows dispatches nobody. Admission happens before the lane write: a failed write is logged and the note still dispatches, with the state already admitted. Check: direct cases against the one wiring-built gate instance, including the failed write. Fallback: pass the wiring's gate in and stop if the seam cannot carry it.
- **Returns differ at each guard.** `null`, `{ dispatched: 0 }` and `missingRuntime()` each produce a different webhook answer, and issue summon returns `{ dispatched: 0 }` after opening a lane change. Check: direct cases assert the exact return at every gate, including no runtime before opening a lane. Fallback: stop if a return cannot be preserved.
- **No assertion is weakened or deleted.** Check: `relay/webhook.test.ts` diff against main is empty. Fallback: stop and report the behaviour delta.

## Dependencies

Task 1, "A failed pipeline wakes from a CI handler you can drive alone", must land first: it owns the dispatcher seam, the shared dispatch closure and the injected process-lifetime cap set. Both tasks rewrite the same dispatch entry, so they ship one at a time. This branch is based on main before task 1 lands, so those pieces are not present here yet.

## Approach

Give the note handler only its slice of inputs from the server wiring, including the label-wake gate instance the wiring already builds, so lane adoption and the later open and update handlers share one coalesce window. Keep the issue-summon path inside the note handler with its own guard order: a note without a change routes there before the MR gates, and opening a lane change dispatches nobody itself. Delete the old note branch in the same change so no untested second path remains, and keep note-only helpers beside the handler that uses them. Rejected: building the gate inside the note handler, which would give the note and label paths two coalesce windows.

## Acceptance criteria

- Given a note event without a change, the note handler routes it to issue summon rather than the merge-request gates.
- Given a system note, or a person's note with no write access, the handler returns `null` and dispatches nobody.
- Given a bot note naming no role, or naming only the operator, the handler returns `null` before the runtime check and before any operator identity read or previous-note read.
- Given a bot note naming a non-operator role, the handler checks the runtime first, then asks whether the author is the operator by user id; given the operator's user id, only the named non-operator roles dispatch with reason `operator_note`; given another bot id, the handler returns `null`.
- Given an operator note, the previous-note reader is not called, and no label or previous-author role joins the dispatch.
- Given a person's reply on a merge request holding `human::question`, the question clears before any dispatch; a failed clear is logged and the note still dispatches. Given an operator note, the question stays open.
- Given a person's merge-request note, the previous-note reader receives the current note id and the previous kit author resolves as a role when not already named; a merged or closed change ignores the state role.
- Given a human note with no named role, no kit or status label and no previous kit author, the handler returns a dispatched count of 0.
- Given a person's GitHub note on an open change that summons a lane-starting role onto a statusless change, the lane labels are written and admitted through the shared gate, so a label-update delivery settling on that state dispatches nobody; a failed lane write is logged and the note still dispatches. A GitLab note, an operator note, or a change with a status writes no lane labels.
- Given two deliveries settling on the same lane label state through the one wiring-built gate, the second dispatches nobody.
- Given a person's issue summon naming a role, the lane change opens with the chosen role, default branch and actor and the handler returns a dispatched count of 0; a system, bot, no-role or no-write issue note returns `null` without opening; with no runtime, `missingRuntime()` is returned before opening.
- Given no runtime on a merge-request note that passes the bot gate, the handler returns `missingRuntime()` before the operator identity read and before any side effect.
- Note events get the same status, body, log lines, messages, reasons, side effects and dispatched count as before, and no other event kind changes.
- No dispatch module imports the server module at runtime; the guard covers the new module and the image copies it.

## Proof

- `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: system note ignored; no write access ignored; bot note dropped before the runtime check and before any identity read or previous-note read; bot note naming only the operator ignored; operator request by id dispatches only the named non-operator roles and skips the previous-note read; human reply clears the question then dispatches (a failed clear still dispatches); operator note leaves the question open; previous author skipped for an operator; GitHub lane adoption admits through the gate, a failed write is logged and the note still dispatches, and a second delivery on the admitted state dispatches nobody; issue summon without an MR opens the lane and returns 0, with its system, bot, no-write, no-role and no-runtime gates; no role returns dispatched 0; no runtime on an MR note returns `missingRuntime()` before the identity read.
- The old note branch is gone from the server module: the only note dispatch path is the dispatcher's note handler.
- A sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty; the MR names any line that differs.
- The runtime-import test covers every new dispatch module for both `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after.

## Open decisions

None.
