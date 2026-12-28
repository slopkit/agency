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

The label-wake gate is one instance per handler, built at the handler wiring (`relay/server.ts:744`), shared across deliveries and by the note, open and update handlers. Rebuilding it per delivery or per handler would re-arm the coalesce window so two GitHub deliveries on one label state could both wake.

The change branch also prints one entry log line (`relay: mr project=… mr=!… action=… labels=…`) before any action branch runs. Open and update must keep that line printed once per delivery at the same point relative to side effects, without duplicating it for the actions that stay behind in task 3.

## In scope

- `open` and `update` as two handlers reached from the dispatcher, deleting their old branches in the same change.
- Bot versus human opener; the draft label write for a human opener on a statusless kit merge request, stopping without a wake; the state-role wake for a human opener with a status; no wake when a human opener's labels resolve no role.
- GitHub per-label settled-label read and coalescing through the one wiring-built label-wake gate instance the note handler also receives, including an open delivery and a label-update delivery on the same label state admitting once; a failed settled-label read falls back to the payload labels.
- The own-working-state skip only for a machine actor, the answered-question wake (and the machine-actor self-clear returning `null` when nothing else changed), and the state-tailored messages.
- The open/update entry log line and every existing log line, message, reason and dispatched count kept unchanged, once per delivery.
- The human-opened merge request dispatch helper and per-label helpers sitting beside the handler that uses them.
- Direct cases at the dispatcher seam; the webhook HTTP suite unchanged; the runtime-import guard and image copy list cover the new modules.

## Out of scope

- The note handler (task 2, which lands before this task) and the reopen, close and merge handlers (task 4).
- Deleting the shared 20-field context and moving the merge-only helpers (task 4).
- The webhook transaction, authentication, ack and stage order; the routes, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.

## Risks and unknowns

- **Open and update share one gate instance with note.** Two GitHub deliveries settling on one label state dispatch nobody the second time, whether the pair is two label updates or an open and its label update; a note adopting labels admits that state through the same gate so the following label-update delivery dispatches nobody. Check: direct cases with one gate instance across deliveries and across handlers; a gate built per call or per handler re-arms the window and fails them.
- **The own-working-state skip is for machine actors only.** A person with the same working state is still woken; a machine actor removing `human::question` when no kit or status changed returns `null`. Check: direct cases for a machine actor, a person, and the machine self-clear.
- **Guard order and returns are behaviour.** The update ignored-check (no kit, status or human-question change) returns `null` before the runtime check; the GitHub settled-label coalesce runs after the runtime check and before the own-working-state skip; the open GitHub coalesce runs before the bot/human split and before the missing-runtime check; a human opener's missing-runtime check runs before the draft-label write, and with no API token a statusless kit merge request returns `null` without writing. Check: direct cases assert each return and its side effects.
- **The change-entry log line is shared by all five actions.** Moving open and update out while reopen, close and merge stay must print `relay: mr project=… action=… labels=…` exactly once for each open and update delivery, before any side effect, and keep it for the remaining actions until task 4. Check: the log-template diff is empty and the HTTP suite's assertions on the line pass unchanged.
- **A move that leaves the old branch beside the new handler leaves the old path untested.** Check: both old branches are deleted in the same change and `relay/webhook.test.ts` passes unchanged.

## Dependencies

Tasks 1 and 2 must land first: this task uses the dispatcher seam and shared closure from task 1 and the wiring-built label-wake gate instance that the note handler from task 2 also receives. Neither has landed on main at planning time; the epic blocks this task on task 2. All four tasks rewrite the same dispatch entry, so they ship one at a time.

## Approach

Move open and update together because they share the settled-label read and the label-wake gate, and hand them the same gate instance the note handler uses so coalescing is one window across note, open and update. Delete their old branches in the same change and keep the human-opened merge request and per-label helpers beside the handlers that use them. The change-entry log line stays printed once per open and update delivery at the same point relative to side effects. Rejected: giving the GitHub settled-label path its own gate, which would let one label state wake twice across deliveries.

## Acceptance criteria

- Given a bot opener on an open action, every role except the acting one is woken; given a human opener on a kit merge request with no status, the handler writes `status::draft` and stops without a wake; given a human opener on a merge request with a status, the state role wakes.
- Given a human opener on a statusless kit merge request and no API token, the handler returns `null` without writing a label; given a human opener whose labels resolve no state role, the handler dispatches nobody.
- Given two GitHub deliveries settling on one label state, whether two label updates or an open and its label update, the second dispatches nobody through the one handler-instance gate; given a failed settled-label read, the payload labels decide.
- Given an update with no kit, status or question change, the handler returns `null`; given a machine actor clearing `human::question` with no kit or status change, it also returns `null`.
- Given a machine actor and its own working state, the update is skipped; given a person with the same working state, it is not skipped.
- Given an answered question removed by a person, the wake carries the answered-question message; given a state change, the state role's message is tailored to the state, other roles keep the label-update message.
- Given no runtime, the handler returns `missingRuntime()` at the point today's branch does: for a human opener before any draft-label write, for a bot opener after the GitHub coalesce check, for an update after the ignored-check and before the settled-label read.
- Every open and update delivery logs the change-entry line once, before any side effect, and keeps the same status, body, log lines, messages, label writes and dispatched count as before; no other action changes.
- No dispatch module imports the server module at runtime; the guard covers the new modules and the image copies them.

## Proof

- `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: bot opener wakes every role except the acting one; human opener with a kit kind writes `status::draft` and stops; human opener with a status wakes the state role; human opener with no token returns `null` without writing; human opener resolving no role dispatches nobody; two GitHub deliveries settling on one label state share one gate, including an open and its label update; a failed settled-label read falls back to the payload labels; update with no kit, status or question change returns `null`; machine self-clear of `human::question` returns `null`; own-working-state skip only for a machine actor; answered-question wake message; state-tailored message; missing runtime returns `missingRuntime()` at each guard.
- A sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty; the MR names any line that differs.
- The runtime-import test covers the new modules for `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after.

## Open decisions

None.
