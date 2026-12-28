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

**Outcome:** `reopen`, `close` and `merge` are handlers reached through the dispatcher, each receives only the inputs it reads, and the shared 20-field context is gone, so a maintainer can change or test a merge, close or reopen rule without the note, CI and open/update inputs in view; every webhook answer, log line, message and dispatched count stays as it is.
**Epic:** [Agent webhook dispatch reads as one handler per event kind](../../epics/janitor-webhook-dispatch-event-kind/plan.md), task 4 of 4. Read the epic first; it carries the state-lifetime rules and the unchanged-suite pin.
**Spec:** `.slopkit/specs/janitor-webhook-dispatch-event-kind/SPEC.md` (background only).

## Problem and evidence

After tasks 1–3 the CI, note, open and update paths have handlers, but `reopen`, `close` and `merge` are still branches of `handleAgentWebhook`'s change branch (`relay/server.ts:1539`–`:1832` on main `779a165e`), and every handler plus the dispatch body still shares one 20-field context that hands note-only callbacks to CI and merge events. The merge path is the one whose token-gated terminal label clearing and `kit::task` slice lane issue close must happen even when the relay has no Rig, while its split wake, docs-only wipe, plain wipe and the janitor sweep need one. It also owns the last process-lifetime set, the janitor sweep key (`relay/server.ts:535`), which the unchanged webhook suite resets through `resetJanitorSweeps` exported from the server, and its helpers (`clearMergedMrLabels`, `maybeSweepJanitorAfterRefactorMerge`, `wipeWork`) sit beside the dispatch body.

That ordering and the wide context are pinned only by the 4,188-line HTTP suite: merge label clearing above the runtime guard, the lane issue close, the split and epic-split wakes, docs wipe-only, and the janitor sweep once per merged merge request are not drivable as separate decisions today.

## In scope

- `reopen`, `close` and `merge` as handlers reached from the dispatcher, deleting their old branches in the same change.
- The change-entry line (`relay: mr project=… mr=!… action=… labels=…`) printed once per reopen, close and merge delivery, before any side effect, as it is for open and update.
- Reopen marks the cold-start hint and returns a dispatched count of 0 with no runtime check and no dispatch.
- Close checks the runtime before wiping the session with `mr_closed` and returns a dispatched count of 1.
- Merge clears terminal labels when it has a token and the change is merged, closes a `kit::task` slice's lane issue, checks the runtime, builds split and epic-split wakes with the delivery's default branch, wipes only for a docs merge while another merge wipes, then runs the janitor sweep once per merged merge request; the returned dispatched count includes the sweep.
- Helpers used only by close and merge (merged-label clearing, the janitor sweep dispatch, the wipe work) sit beside the handler that uses them.
- The shared 20-field context is deleted: every handler takes only its slice, truly common inputs stay in one common slice, and the dispatcher builds each slice from the server wiring. Only the handler that reads the cold-start marker, the lane issue closer or the label writer receives it.
- The sweep set stays a process-lifetime module set; all handler instances share it; `resetJanitorSweeps` stays exported from the server and clears that same set for the webhook suite.
- Server wiring passes the handlers in and is wiring only; the prompts reference table and comments that name the server as the home of the merge helpers or the dispatch body name the new home instead.
- Direct cases cover merge ordering and side effects; the webhook HTTP suite stays unchanged; the runtime-import guard covers every new dispatch module including a subdirectory spelling; the image copy list includes every new module.

## Out of scope

- The CI, note, open and update handlers' decisions (tasks 1–3, landed before this), except for deleting their now-unused part of the wide context.
- The webhook transaction, authentication, ack and stage order; the routes, console, hosted App and connection router.
- Any change to HTTP status, headers or bodies, log wording, wake reasons, messages, label writes, role selection, or who wakes.
- `relay/dispatch.ts` mechanisms, session lifecycle and prompt assembly.

## Risks and unknowns

- **Each guard's timing is behaviour, and reopen has none.** Reopen marks the cold-start hint and returns a dispatched count of 0 even with no runtime; close returns `missingRuntime()` before any wipe; a merge with no runtime still clears terminal labels and closes a task's lane issue, then returns `missingRuntime()` before the split wake, wipe and janitor sweep, so the sweep never runs without a runtime. Check: direct cases for each return at each guard, including zero side effects after the guard. Fallback: none; stop if a case cannot preserve the order.
- **Token-gated merge writes stay best-effort.** With no API token the merge clears no labels and still runs the rest; a non-terminal merge action (no merged state and no `mergedAt`) clears no labels; close never clears labels; a failed label read or write, a failed lane issue close and a failed janitor sweep log and never fail the delivery, and a failed sweep contributes 0 to the dispatched count. Check: direct cases for each: no token, non-terminal merge, failing label write, failing lane close, failing sweep, and a close that touches no label. Fallback: none.
- **The sweep key and its set are process-lifetime, and tests must not leak them.** Two merges of the same merge request across handler instances share one set and sweep once; a different merge request sweeps again; an already-run key logs the skip; `resetJanitorSweeps` imported from the server clears the set the merge handler reads. Direct cases must inject or reset their sweep state per case rather than share the module set, or one case hides the lifetime rule it pins. Check: direct cases with two instances sharing one set, one instance with a fresh set after reset, and the unchanged HTTP suite's reset. Fallback: none.
- **The sweep runs after the wake, only for a refactor merge.** A merge that is not `kit::refactor` sweeps not at all; a refactor merge runs split, docs or plain wipe first and the sweep after, using the runtime client and the delivery's default branch (delivery value, then the trigger-ref environment fallback, then `main`). Check: direct cases report the order of side effects and the count, and a `kit::spec` split and `kit::epic` epic-split wake carrying the default branch from the delivery and from the fallback. Fallback: none.
- **Deleting the wide context touches every handler.** No handler may receive a note-only callback for a CI or merge event, nor the cold-start marker outside reopen, the lane issue closer outside merge, or the label writer outside the handlers that write labels. Check: the type shapes and direct cases inject only a handler's own slice. Fallback: none.
- **Naming the old homes goes stale.** The prompts reference table names `relay/server.ts` as a loader of the relay wake prompt, and the header comment of the production side-effects module says the merge helper, the wipe helper and the dispatch body stay in the server. Check: the reference table names the module that now builds the merge wake messages instead of the server wiring, and no comment says a moved helper stays in the server. Fallback: none.
- **A move that leaves an old branch beside the new handler leaves the old path untested.** Check: the old reopen, close and merge branches are deleted in the same change, `relay/webhook.test.ts` passes unchanged, and the log-template diff is empty.
- **A handler module importing the server fails the guard, and an uncopied module breaks the image.** Check: the runtime-import test covers every new dispatch module for `./server.ts` and `../server.ts`, and `relay/dockerfile.test.ts` passes with every new module copied.

## Dependencies

Tasks 1, 2 and 3 must land first (MRs !442, !443 and !444): this task deletes the shared context those tasks slice and receives the dispatcher seam, the shared closure and the wiring-built inputs they established. All four tasks rewrite the same dispatch entry, so they ship one at a time with serial merges.

## Approach

Drop the shared 20-field context only after the other kinds have handlers, so each handler can be given its own slice from the server wiring in one move and cannot quietly keep a note-only callback; one common slice carries only what every handler truly needs plus the shared closure. Keep the sweep set one process-lifetime set: whether the server passes it in as it passes the CI cap set or re-exports the reset from the module that owns the merge handler is the developer's choice, as long as every handler instance and the server's exported reset see the same set. Compare merge, close and reopen ordering against the unchanged HTTP cases before deleting the old branches, and keep the change-entry line printed once per delivery at its current point relative to side effects. Rejected: keeping the wide context and passing it to every handler, which leaves note-only callbacks on CI and merge events and repeats the coupling this epic removes.

## Acceptance criteria

- Given a reopen, the cold-start hint is marked and no wake is dispatched; given a reopen on a relay with no runtime, the hint is still marked and a dispatched count of 0 is returned.
- Given a close, the session is wiped with `mr_closed` and a dispatched count of 1 is returned; given a close on a relay with no runtime, `missingRuntime()` is returned and no session is wiped.
- Given a merge on a relay with no runtime, terminal labels are still cleared and a `kit::task` slice's lane issue is still closed before `missingRuntime()` is returned, and no split wake, wipe or janitor sweep runs.
- Given a merge with no API token, no label is cleared and the merge still proceeds; given a merge action whose change is not merged (no merged state and no `mergedAt`), no label is cleared; given a close, no label is cleared.
- Given a failed label write, a failed lane issue close or a failed janitor sweep, the failure is logged and the delivery still returns its dispatched count, with a failed sweep contributing nothing to the count.
- Given a merge of a `kit::spec` or `kit::epic` merge request, the split or epic-split wake is built with the delivery's default branch (falling back to the trigger-ref environment value and then `main`); given a docs merge, the session is wiped only; given another merge, the session is wiped.
- Given a `kit::refactor` merge, the janitor sweep runs after the split, docs or plain wipe and adds 1 to the dispatched count when it ran; given a non-refactor merge, it does not run.
- Given two merges of the same merge request, across handler instances sharing the process-lifetime sweep set, the janitor sweep runs once; given `resetJanitorSweeps` called from the server, the set the merge handler reads is cleared.
- Every reopen, close and merge delivery prints the change-entry line once, before any side effect, and gets the same status, body, log lines, messages, reasons, label writes, side effects in the same order and dispatched count as before.
- Each handler receives only the context it reads: the note handler has the previous-note reader, operator check, label writer, lane adoption, label-wake gate, question clearing and issue-lane open; the CI handler has the merge request and pipeline readers and the cap; open and update have the identity mapping, label-wake gate, settled-label reader and state message inputs; merge has the API token, label writer, lane issue close, split message inputs, session wipe, sweep inputs and environment; reopen has the cold-start marker; no handler receives a note-only callback for a CI or merge event.
- The common slice carries only inputs every handler needs; the server's dispatch entry is wiring only and still exports `resetJanitorSweeps`.
- The prompts reference table names the module that now builds the merge wake messages, not the server wiring, and no comment names the server as the home of a moved helper.
- No dispatch module imports the server module at runtime; the guard covers the new modules for `./server.ts` and `../server.ts`; the image copies every new module.

## Proof

- `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty; `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- The MR names its direct cases: reopen marks the cold-start hint without a dispatch and returns 0 with no runtime; close wipes with `mr_closed` and returns 1, and without a runtime returns `missingRuntime()` and wipes nothing; merge clears terminal labels above the missing-runtime return, with a failed label write logging and not failing the delivery; a merge with no token clears no label, a non-terminal merge clears no label, and a close clears no label; lane issue close runs for a `kit::task` slice and a failed close logs; `kit::spec` split and `kit::epic` epic-split wakes carry the delivery's default branch and the fallback; a docs merge wipes only; another merge wipes; a refactor sweep runs after the wake and adds 1, a non-refactor merge sweeps not at all, a failing sweep logs and contributes 0; the sweep runs once per merged MR across two handler instances and does not run without a runtime; a merge with no runtime returns `missingRuntime()` after the above-guard side effects. Direct cases inject or reset their own sweep state.
- The change-entry line is asserted once per reopen, close and merge direct case, before side effects; a sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source under `relay/` is empty, and the MR names any line that differs.
- The runtime-import test covers every new dispatch module for `./server.ts` and `../server.ts`; `relay/dockerfile.test.ts` passes.
- Report `wc -l relay/server.ts` and the span of the dispatch entry before and after: the entry is wiring only, `resetJanitorSweeps` is still exported from the server, and the 20-field context type is gone.
- The prompts reference table row for the relay wake prompt names the new module instead of the server, and the production side-effects header comment no longer names a moved helper as living in the server.

## Open decisions

None.
