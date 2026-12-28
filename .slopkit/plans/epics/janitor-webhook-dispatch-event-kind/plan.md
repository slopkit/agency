---
title: Agent webhook dispatch reads as one handler per event kind
status: "status::ready"
kind: epic
spec: janitor-webhook-dispatch-event-kind
source_mr_iid: 428
split_from_mr_iid: 428
mr_iid: 428
---
# Agent webhook dispatch reads as one handler per event kind

**Outcome:** a maintainer changing how one forge event wakes a role (a note, a failed pipeline, an MR open, label update, close, reopen or merge) edits and tests that event's handler alone, and every message, wake reason, log line, side-effect order and dispatched count stays as it is.

**Spec:** `.slopkit/specs/janitor-webhook-dispatch-event-kind/SPEC.md`.

**Delivery shape:** medium · epic + four tasks · one dispatch body split by event kind and MR action, each kind reviewable on its own against the unchanged webhook HTTP suite.

## Problem and evidence

`handleAgentWebhook` in `relay/server.ts` is 566 lines (`:1271`–`:1836`) inside a 2,016-line file on main `779a165e`. It reads one 20-field context object and branches over three event kinds and five MR actions in one body:

- `note` (`:1327`–`:1487`, about 160 lines)
- `ci` (`:1489`–`:1537`, about 50 lines)
- `change` (`:1539`–`:1832`, about 290 lines) across `reopen`, `close`, `merge`, `open` and `update`

Six helpers beside it add about 250 lines (`:1017`–`:1269`): `isPerLabelDelivery`, `settledLabels`, `summonOnIssue`, `dispatchHumanOpenedMr`, `clearMergedMrLabels` and `clearQuestionOnReply`. A CI event is handed the note-only previous-note reader and operator identity check on the same context; a merge runs beside note-only callbacks.

The cost shows in the history: `relay/server.ts` took 119 commits in the ninety days to 2026-12-28, and recent changes each edited this dispatch beside two unrelated kinds (the subscription prompt line, GitHub issue-lane open and close, the janitor sweep after a refactor merge, the label-wake gate, merged-label clearing).

Dispatch is reachable only through `relay/webhook.test.ts`: 4,188 lines and 151 cases, each asserting a rule after a signed HTTP request, project resolution and a recorded response. A rule such as the pipeline failure cap (`:3245`) or GitHub per-label coalescing (`:3380`) has no seam of its own, so its decision table is not what a test drives.

## What the epic delivers

- One dispatch entry with today's input contract and result shape (`null` or a dispatched count with an optional error), wired into the webhook handler from the server module. No route, authentication, ack, status, header or header set changes.
- A handler for each event kind (`note`, `ci`) and each MR action (`reopen`, `close`, `open`, `update`, `merge`), called from one dispatcher and given only the context it reads. An unknown kind or action returns `null`, as today.
- One shared dispatch closure every handler calls: subscription-line enrichment (agent-mode messages only), the missing-runtime rejection and the default project path. No handler copies it.
- Direct handler tests at the dispatcher seam with injected readers, writers and state fakes. `relay/webhook.test.ts` stays unchanged as the behaviour pin.
- State keeps its lifetime: the CI failure cap set and the janitor sweep key stay process-lifetime module sets that the wiring passes in and every handler instance shares, including one handler per hosted connection; only the label-wake gate is created once per handler instance, shared across deliveries and by the note, open and update handlers. The server still exports `resetJanitorSweeps` so the unchanged webhook suite can reset the sweep set.
- No dispatch module imports the server module; the server wires the handlers the way it wires the route groups, and the runtime-import test that guards the route groups covers the new modules. Every new module is on the image copy list that `relay/dockerfile.test.ts` walks.
- The prompts reference table points at the module that chooses a wake prompt, not at the server wiring.

## Out of scope

- The webhook transaction, authentication and ack stages, route groups, stored connection hooks, hosted App and tenant lifecycle, and the outer router.
- `relay/dispatch.ts` mechanisms (create, prompt, resume, retry, silence detection), session lifecycle and prompt assembly.
- Any change to HTTP status, headers or bodies, log wording, wake reasons or messages, label writes, role selection, or who wakes.
- Public package API, CLI flags, config keys, persisted formats, new dependencies, lockfile changes or layer hash refreshes.
- Splitting the console or the GitLab client.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A failed pipeline wakes from a CI handler you can drive alone | — | the CI branch reads as its own handler: MR and pipeline reads, the consecutive-failure cap and its one cap-wake record, the wake message, and the token, runtime and missing-MR returns; the dispatcher seam and the shared dispatch closure exist; the cap set is passed in and shared across handler instances; direct cases cover the cap (including two handler instances sharing one set), the returns and the wake decision; HTTP behaviour unchanged |
| 2 | A comment, mention or issue summon wakes from a note handler | 1 | the note branch reads as its own handler: write check, bot drop versus operator request by id, question clearing on a human reply, previous-note read and role resolution, GitHub lane adoption admitting through the label-wake gate, issue summon and the per-role loop; direct cases cover each gate, their order and the returns; HTTP behaviour unchanged |
| 3 | An MR open or label update wakes from its own handler | 2 | `open` and `update` read as two handlers sharing the one label-wake gate with the note handler: bot versus human opener, the draft label write for a statusless kit MR, GitHub per-label settled-label read and coalescing, own-working-state skip for a machine actor, answered-question wake, state-tailored messages; direct cases cover each decision; HTTP behaviour unchanged |
| 4 | An MR merge, close or reopen leaves its own handler and the wide context is gone | 3 | `reopen`, `close` and `merge` read as handlers: cold-start mark, session wipe, merge label clearing above the runtime guard, lane issue close, split and epic-split wakes, docs wipe-only, janitor sweep on the process-lifetime sweep set; the shared 20-field context is deleted and each handler takes only its slice; helpers sit beside the handler that uses them, with `resetJanitorSweeps` still exported from the server; server wiring passes the handlers in; the prompts table is updated; direct cases cover merge ordering and side effects; HTTP behaviour unchanged |

Task boundaries:

- Task 1 owns the dispatcher entry seam, the shared dispatch closure, the CI handler and the injection of the process-lifetime failure-cap set. It leaves the note and change branches in place apart from the CI call.
- Task 2 owns the note handler, issue summon and question clearing. It does not move label-update or merge rules; its lane adoption admits through the gate instance the wiring also hands to task 3's handlers.
- Task 3 owns the `open` and `update` handlers, the settled-label read, and the human-opened MR dispatch helper, and receives the one per-handler label-wake gate the wiring already builds.
- Task 4 owns `reopen`, `close`, `merge`, the merged-label-clearing helper, the janitor sweep call (keeping the sweep set process-lifetime and `resetJanitorSweeps` exported from the server) and the deletion of the shared context type. It leaves the server with wiring only.

Why this order: the CI branch is the smallest and depends on no note-only or merge-only input, so it establishes the dispatcher seam and the shared closure at the least risk. Note comes next because it carries the gates that decide who may wake a role and because a dispatch with no runtime is first observable on that path. Open and update share the label-wake gate and the settled-label read, so they move as one slice once a context slice is built per handler. Merge is the largest branch and owns side effects above the runtime guard, so it goes last, when the wide context is deleted and its ordering is compared against the unchanged HTTP cases.

## Risks that shape the split

- **State lifetime is behaviour.** `ciCapNotified` (`relay/env-deps.ts:435`) and `janitorSweepsDispatched` (`relay/server.ts:535`) are process-lifetime module sets: one set for the whole process, shared across every handler instance `createRelayHandler` builds, including one per hosted connection. A per-handler copy would re-arm the cap or the sweep, and the HTTP suite would not catch it because its tests use the module set. The label-wake gate is different: `createRelayHandler` builds one gate with `createLabelWakeGate` (`relay/server.ts:744`), shared across deliveries and across the note, open and update handlers of that instance. Task 1 passes the cap set in from the wiring and pins two handler instances sharing one set; task 2 gives the note handler the wiring's gate and task 3 gives open and update the same instance, with direct cases pinning two deliveries settling on one label state and a note adoption admitting through that gate; task 4 keeps the sweep set at module level and its once-per-merged-MR key. The existing HTTP cases stay unchanged.
- **The return value decides the webhook stage's log and error answer.** `null` prints `relay: ignore object_kind=<kind>`, `{ dispatched: 0 }` prints `relay: dispatched 0 session(s) ...`, and `missingRuntime()` prints `relay: <error>` with no dispatched count. Each task keeps the exact return at every guard and asserts it in its direct cases.
- **Guard order is behaviour, and one gate is a security decision.** Merge clears terminal labels and closes a task's lane issue above the runtime guard, so a relay with no Rig still records a merge and only the split or wipe step returns `missingRuntime()`. A human reply clears `human::question` before dispatch. A bot note naming no role returns `null` before the runtime check and before any `/user` read; the operator exception is decided by user id (`isOperatorActor`), never by username, and dispatches only the named non-operator roles. Task 2 owns this and its direct cases include a bot note naming no role making no identity read, and an operator-id request waking only the named role.
- **The shared closure must stay one copy.** Subscription-line enrichment applies only when the mode is `agent` and a message exists; split and wipe wakes are untouched. The closure also owns the missing-runtime rejection and the default project path. Task 1 creates it and every later handler calls it.
- **The behaviour pin is HTTP-only and must not change.** `relay/webhook.test.ts` reaches a rule through a signed request and stays unchanged through every task. A move that leaves the old branch beside the new handler leaves the old path untested, so each task deletes its old branch in the same change. An assertion that has to change is a behaviour delta and stops the task.
- **Imports point one way and the image copy list is walked.** Handlers take their inputs from the server wiring and never import the server module. The route groups already guard this with a runtime-import test (it skips type-only imports and checks `./server.ts` and `../server.ts`); tasks 1 to 4 extend it to the new dispatch modules wherever they sit, so a module in a subdirectory importing `../server.ts` is caught as well as one beside the server. `relay/dockerfile.test.ts` walks the server's local imports, so a new module the server reaches fails that test until the Dockerfile copies it, as a file or as a directory.
- **All four tasks rewrite the same dispatch entry.** Ship one at a time with serial merges, and keep each diff a move plus its direct cases rather than a move plus a rename.

## Acceptance criteria

- Every existing request to `/hooks/gitlab` and `/hooks/github` gets the same status, body, log lines, wake reasons, messages and dispatched count as before, with side effects in the same order, for note, CI and every change action.
- Each event kind and each MR action has one handler, reached through one dispatcher and callable directly with its inputs and fakes, so a maintainer can exercise its decisions without a signed webhook request. A new event kind is one handler and one dispatcher case, not a new branch inside an existing kind.
- An unknown event kind or change action returns `null`; the dispatcher holds no decision beyond mapping a kind and action to its handler.
- Given a bot note naming no role, the handler returns `null` before any runtime check or identity read; given a bot note naming a role written by the operator's user id, only the named non-operator roles dispatch; a person's reply on an MR with `human::question` clears the label before the note wake, and a failed clear still dispatches.
- Given a merge on a relay with no runtime, terminal labels are still cleared and a task's lane issue is still closed before the missing-runtime error is returned; given a merge of a kit::spec or kit::epic MR, the split wake is built with the delivery's default branch.
- Given an MR whose consecutive failures reached the cap, a second delivery dispatches no second cap wake, including when it arrives at another handler instance (another hosted connection) sharing the one process-lifetime cap set, while a different MR still gets its own cap wake. Given two GitHub deliveries settling on the same label state, the second dispatches nobody through the one per-handler gate; given a person's GitHub note that adopts lane labels, the gate admits the adopted state so the label-update delivery that follows dispatches nobody.
- Each handler receives only the context it reads: the note handler has the previous-note reader, operator identity check, label writer, lane adoption, the label-wake gate and question clearing and issue-lane open; the CI handler has the MR and pipeline readers and the cap; open and update have the identity mapping, label-wake gate, settled-label reader and state message inputs; merge has label clearing, lane issue close, split message inputs, session wipe and janitor sweep. No handler receives a note-only callback for a CI or merge event.
- The shared dispatch closure exists once and every handler calls it: a subscribed MR's agent wake carries the subscription line, a split or wipe wake does not, and a `projectPath` on the work item wins over the event's.
- No dispatch module imports the server module at runtime, including from a subdirectory through `../server.ts`; the runtime-import test that guards the route groups covers every new dispatch module. The server passes the handlers in and still exports `resetJanitorSweeps`; `relay/dockerfile.test.ts` passes with every new module copied.
- The prompts reference table names the module that chooses a wake prompt, not the server wiring.
- `npm run check:types`, `npm run lint` and `npm test` pass, and `relay/webhook.test.ts` is unchanged from main in every task.

## Proof

- At each task: `git diff <task-base>..HEAD -- relay/webhook.test.ts` is empty, the full suite is green, and `npm run check:types` and `npm run lint` pass. The suite count grows only by the task's new direct cases, reported in the MR.
- Each task's MR names its direct cases, which cover its decision table at the dispatcher seam:
  - Task 1: wake on green and on failed; consecutive-failure cap reached; cap recorded once per MR; a second MR keeps its own cap; two handler instances sharing one cap set give one cap wake; no MR id or status returns `null`; unreadable MR returns `null`; missing token returns `null`; missing runtime returns `missingRuntime()`; a failed pipeline list read falls back to none.
  - Task 2: system note ignored; no write access ignored; bot note dropped before the runtime check and before any identity read; operator request by id dispatches only the named non-operator roles; human reply clears the question and then dispatches (a failed clear still dispatches); operator note leaves the question open; previous author skipped for an operator; GitHub lane adoption admits through the gate and a failed write is logged; issue summon without an MR; no role returns dispatched 0.
  - Task 3: bot opener wakes every role except the acting one; human opener with a kit kind writes `status::draft` and stops; human opener with a status wakes the state role; two GitHub deliveries settling on one label state share one gate; a failed settled-label read falls back to the payload labels; update with no kit, status or question change returns `null`; own-working-state skip only for a machine actor; answered-question wake message; state-tailored message; missing runtime returns `missingRuntime()`.
  - Task 4: reopen marks the cold-start hint without a dispatch; close wipes with `mr_closed`; merge clears terminal labels above the missing-runtime return, and a failed label write logs without failing the delivery; lane issue close runs for a kit::task slice and a failed close logs; kit::spec split and kit::epic epic-split wakes carry the default branch; a docs merge wipes only; another merge wipes; the janitor sweep runs once per merged MR; a merge with no runtime returns `missingRuntime()` after the above-guard side effects.
- Log and message templates are constants. At each task a sorted, whitespace-normalised diff of removed against added `relay:` log and `console.error` template lines in non-test source files under `relay/` is empty; the MR names any line that differs.
- Import direction: the runtime-import test that already guards the route groups is extended to every new dispatch module, checking both `./server.ts` and `../server.ts` spellings, and finds no runtime import of the server module. The type and lint gate compiles the server wiring.
- Shape: `wc -l relay/server.ts` (2,016 on main `779a165e`) and the span of the dispatch entry (`:1271`–`:1836`, 566 lines on main) are reported before and after each task. After task 4 the server's dispatch entry is wiring only, `resetJanitorSweeps` is still exported from the server, and the 20-field context type is gone.
- `relay/dockerfile.test.ts` passes in each task's MR.

## Open decisions

None.
