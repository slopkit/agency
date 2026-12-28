---
title: An MR open or label update wakes from its own handler
status: "status::draft"
kind: task
parent: janitor-webhook-dispatch-event-kind
spec: janitor-webhook-dispatch-event-kind
source_mr_iid: 428
split_from_mr_iid: 428
mr_iid: 444
---
# An MR open or label update wakes from its own handler

**Outcome:** the `open` and `update` actions read as two handlers sharing the one label-wake gate with the note handler, with bot versus human opener, the draft label write for a statusless kit merge request, GitHub per-label settled-label read and coalescing, the own-working-state skip for a machine actor, the answered-question wake and state-tailored messages; direct cases cover each decision; HTTP behaviour is unchanged.
**Epic:** [Agent webhook dispatch reads as one handler per event kind](../../epics/janitor-webhook-dispatch-event-kind/plan.md), task 3 of 4. Read the epic first; it carries the state-lifetime rules and the unchanged-suite pin.
**Spec:** `.slopkit/specs/janitor-webhook-dispatch-event-kind/SPEC.md` (background only).

## Problem and evidence

After task 2 the CI and note kinds have handlers, but the open and update actions are still branches of the roughly 290-line change branch inside `handleAgentWebhook` (`relay/server.ts:1539`–`:1832` on main `779a165e`), beside reopen, close and merge and their helpers (`isPerLabelDelivery`, `settledLabels`, `dispatchHumanOpenedMr`). The GitHub per-label coalescing rule (pinned only at `relay/webhook.test.ts:3380`) and the settled-label read have no seam a test can drive without a signed request, and a change to an open or update rule is reviewed beside merge's side effects.

The label-wake gate is one instance per handler, shared across deliveries and by the note, open and update handlers. Rebuilding it per delivery or per handler would re-arm the coalesce window so two GitHub deliveries on one label state could both wake.

## In scope

- `open` and `update` as two handlers reached from the dispatcher, deleting their old branches in the same change.
- Bot versus human opener; the draft label write for a human opener on a statusless kit merge request, stopping without a wake; the state-role wake for a human opener with a status.
- GitHub per-label settled-label read and coalescing through the one wiring-built label-wake gate instance the note handler also receives, with a failed settled-label read falling back to the payload labels.
- The own-working-state skip only for a machine actor, the answered-question wake, and the state-tailored messages.
- The human-opened merge request dispatch helper and per-label helpers sitting beside the handler that uses them.
- Direct cases at the dispatcher seam; the webhook HTTP suite unchanged; the runtime-import guard and image copy list cover the new modules.

## Out of scope

- The note handler (task 2, already landed) and the reopen, close and merge handlers (task 4).
- Deleting the shared 20-field context and moving the merge-only helpers (task 4).
- The webhook transaction, authentication, ack and stage order; the routes, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.

## Risks and unknowns

- **Open and update share one gate instance with note.** Two GitHub deliveries settling on one label state dispatch nobody the second time, and a note adopting labels admits that state through the same gate so the following label-update delivery dispatches nobody. Check: direct cases with one gate instance across deliveries; a gate built per call re-arms the window and fails them.
- **The own-working-state skip is for machine actors only.** A person with the same working state is still woken. Check: direct cases for both a machine actor and a person.
- **Guard order and returns are behaviour.** A human opener on a statusless kit merge request writes `status::draft` and stops; an update with no kit, status or question change returns `null`; a merge request naming no runtime returns `missingRuntime()`. Check: direct cases assert each return.
- **A move that leaves the old branch beside the new handler leaves the old path untested.** Check: both old branches are deleted in the same change and `relay/webhook.test.ts` passes unchanged.

## Dependencies

Tasks 1 and 2 must land first: this task uses the dispatcher seam and shared closure from task 1 and the wiring-built label-wake gate instance that the note handler from task 2 also receives. All three rewrite the same dispatch entry, so they ship one at a time.

## Approach

Move open and update together because they share the settled-label read and the label-wake gate, and hand them the same gate instance the note handler uses so coalescing is one window across note, open and update. Delete their old branches in the same change and keep the human-opened merge request and per-label helpers beside the handlers that use them. Rejected: giving the GitHub settled-label path its own gate, which would let one label state wake twice across deliveries.

## Acceptance criteria

- Given a bot opener on an open action, every role except the acting one is woken.
- Given a human opener on a kit merge request with no status, the handler writes `status::draft` and stops without a wake.
- Given a human opener on a merge request with a status, the state role wakes.
- Given two GitHub label-update deliveries settling on one label state, the second dispatches nobody through the one handler-instance gate; given a failed settled-label read, the payload labels decide.
- Given an update with no kit, status or question change, the handler returns `null`.
- Given a machine actor and its own working state, the update is skipped; given a person with the same working state, it is not skipped.
- Given an answered question, the wake carries the answered-question message; given a state change, the message is tailored to the state.
- Given no runtime, the handler returns `missingRuntime()` at the point today's branch does.
- Open and update events get the same status, body, log lines, messages and dispatched count as before, and no other action changes.
- No dispatch module imports the server module at runtime; the guard covers the new modules and the image copies them.

## Proof

- `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: bot opener wakes every role except the acting one; human opener with a kit kind writes `status::draft` and stops; human opener with a status wakes the state role; two GitHub deliveries settling on one label state share one gate; a failed settled-label read falls back to the payload labels; update with no kit, status or question change returns `null`; own-working-state skip only for a machine actor; answered-question wake message; state-tailored message; missing runtime returns `missingRuntime()`.
- A sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty; the MR names any line that differs.
- The runtime-import test covers the new modules for `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after.

## Open decisions

None.
