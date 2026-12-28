---
title: An MR merge, close or reopen leaves its own handler and the wide context is gone
status: "status::draft"
kind: task
parent: janitor-webhook-dispatch-event-kind
spec: janitor-webhook-dispatch-event-kind
source_mr_iid: 428
split_from_mr_iid: 428
mr_iid: 445
---
# An MR merge, close or reopen leaves its own handler and the wide context is gone

**Outcome:** `reopen`, `close` and `merge` read as handlers; each handler receives only the inputs it reads and the shared 20-field context is deleted; the merge handler keeps the terminal-label clear and lane issue close above the runtime guard and the janitor sweep on the process-lifetime sweep set; the server wires the handlers in and still exports `resetJanitorSweeps`; the prompts reference table points at the module that chooses a wake prompt; direct cases cover merge ordering and side effects; HTTP behaviour is unchanged.
**Epic:** [Agent webhook dispatch reads as one handler per event kind](../../epics/janitor-webhook-dispatch-event-kind/plan.md), task 4 of 4. Read the epic first; it carries the state-lifetime rules and the unchanged-suite pin.
**Spec:** `.slopkit/specs/janitor-webhook-dispatch-event-kind/SPEC.md` (background only).

## Problem and evidence

After task 3 the CI, note, open and update paths have handlers, but `reopen`, `close` and `merge` are still branches of `handleAgentWebhook`'s change branch (`relay/server.ts:1539`–`:1832` on main `779a165e`), and every handler and the dispatch body still share one 20-field context that hands note-only callbacks to CI and merge events. The merge path is the one whose side effects — terminal label clearing and task lane issue close — must happen even when the relay has no Rig, and it owns the last process-lifetime set, the janitor sweep key (`relay/server.ts:535`), which the unchanged webhook suite resets through `resetJanitorSweeps` exported from the server.

Its ordering and the wide context only have the 4,188-line HTTP suite as a pin: merge label clearing above the runtime guard, the lane issue close, the split and epic-split wakes, docs wipe-only, and the janitor sweep once per merged merge request are not drivable as separate decisions today.

## In scope

- `reopen`, `close` and `merge` as handlers reached from the dispatcher, deleting their old branches in the same change.
- Reopen marks the cold-start hint without a dispatch; close wipes the session with `mr_closed`; merge clears terminal labels above the runtime guard, closes a `kit::task` slice's lane issue, runs the janitor sweep once per merged merge request above the runtime guard, builds split and epic-split wakes with the delivery's default branch, and wipes only for a docs merge while another merge wipes.
- Merge-only helpers, including merged-label clearing, sit beside the handler that uses them.
- The shared 20-field context is deleted: every handler takes only its slice, keeping any truly common inputs in one common slice, and the dispatcher builds each from the server wiring.
- The sweep set stays a process-lifetime module set; all handler instances share it; `resetJanitorSweeps` stays exported from the server and clears that same set for the webhook suite.
- Server wiring passes the handlers in; the prompts reference table names the module that chooses a wake prompt.
- Direct cases cover merge ordering and side effects; the webhook HTTP suite stays unchanged; the runtime-import guard covers every new dispatch module including a subdirectory spelling; the image copy list includes every new module.

## Out of scope

- The CI, note, open and update handlers' decisions (tasks 1–3, already landed), except for deleting their now-unused part of the wide context.
- The webhook transaction, authentication, ack and stage order; the routes, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.
- `relay/dispatch.ts` mechanisms, session lifecycle and prompt assembly.

## Risks and unknowns

- **Merge side effects sit above the runtime guard.** With no Rig, terminal labels are still cleared and a task's lane issue is still closed before `missingRuntime()` is returned; a failed label write or failed close logs and does not fail the delivery; only the split or wipe step returns the missing-runtime error. Check: direct cases for a merge with no runtime, a failing label write and a failing close.
- **The sweep set and its once-per-MR key are process-lifetime.** Two merges of the same merge request across handler instances sweep once, and an imported `resetJanitorSweeps` clears the set the merge handler uses. Check: direct cases across two handler instances plus the unchanged HTTP suite's reset.
- **A split wake uses the delivery's default branch.** Check: direct case for a `kit::spec` split and a `kit::epic` epic-split wake.
- **Deleting the wide context touches every handler.** No handler may receive a note-only callback for a CI or merge event. Check: the type shapes and direct cases inject only a handler's own slice.
- **A helper moved away from the prompts table breaks the reference.** Check: the prompts reference table passes and names the module that chooses a wake prompt.
- **A move that leaves an old branch beside the new handler leaves the old path untested.** Check: old reopen, close and merge branches are deleted in the same change and `relay/webhook.test.ts` passes unchanged.

## Dependencies

Tasks 1, 2 and 3 must land first: this task deletes the shared context those tasks slice and receives the gate, closure and cap set they established. All four tasks rewrite the same dispatch entry, so they ship one at a time with serial merges.

## Approach

Drop the shared 20-field context only after the other kinds have handlers, so each handler can be given its own slice from the server wiring in one move and a handler cannot quietly keep a note-only callback. Keep the sweep set at module level so every handler instance and the exported `resetJanitorSweeps` share it, and compare merge ordering against the unchanged HTTP cases before removing the old branch. Rejected: keeping the wide context and passing it to every handler, which leaves note-only callbacks on CI and merge events and repeats the coupling this epic removes.

## Acceptance criteria

- Given a reopen, the cold-start hint is marked and no wake is dispatched.
- Given a close, the session is wiped with `mr_closed`.
- Given a merge on a relay with no runtime, terminal labels are still cleared and a `kit::task` slice's lane issue is still closed before `missingRuntime()` is returned; given a failed label write or a failed lane close, it is logged without failing the delivery.
- Given a merge of a `kit::spec` or `kit::epic` merge request, the split or epic-split wake is built with the delivery's default branch; given a docs merge, the session is wiped only; given another merge, the session is wiped.
- Given two merges of the same merge request, across handler instances sharing the process-lifetime sweep set, the janitor sweep runs once; given `resetJanitorSweeps` called from the server, the set the merge handler reads is cleared.
- Each handler receives only the context it reads: the note handler has the previous-note reader, operator check, label writer, lane adoption, label-wake gate, question clearing and issue-lane open; the CI handler has the merge request and pipeline readers and the cap; open and update have the identity mapping, label-wake gate, settled-label reader and state message inputs; merge has label clearing, lane issue close, split message inputs, session wipe and janitor sweep; no handler receives a note-only callback for a CI or merge event.
- The server's dispatch entry is wiring only and still exports `resetJanitorSweeps`.
- The prompts reference table names the module that chooses a wake prompt, not the server wiring.
- Reopen, close and merge events get the same status, body, log lines, messages and dispatched count as before, with side effects in the same order.
- No dispatch module imports the server module at runtime; the guard covers the new modules for `./server.ts` and `../server.ts`; the image copies every new module.

## Proof

- `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: reopen marks the cold-start hint without a dispatch; close wipes with `mr_closed`; merge clears terminal labels above the missing-runtime return and a failed label write logs without failing; lane issue close runs for a `kit::task` slice and a failed close logs; `kit::spec` split and `kit::epic` epic-split wakes carry the default branch; a docs merge wipes only; another merge wipes; the janitor sweep runs once per merged MR; a merge with no runtime returns `missingRuntime()` after the above-guard side effects.
- A sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty; the MR names any line that differs.
- The runtime-import test covers every new dispatch module for `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after: the entry is wiring only, `resetJanitorSweeps` is still exported from the server, and the 20-field context type is gone.

## Open decisions

None.
