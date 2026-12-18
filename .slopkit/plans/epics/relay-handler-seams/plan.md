---
title: Give each relay route its own handler
status: "status::draft"
kind: epic
spec: relay-handler-seams
source_mr_iid: 308
split_from_mr_iid: 308
mr_iid: 320
---
# Give each relay route its own handler

**Outcome:** `createRelayHandler` wires its dependencies and returns an ordered list of route-group handlers. Health, events, re-drive, console, operator and webhook each live in a handler of the form `(req, res, url) => Promise<boolean>`, the webhook's transaction reads as named stages in order, and one helper owns replies and one owns the 204 ack. Every request answers with the same status, headers and body as before.

**Spec:** `.slopkit/specs/relay-handler-seams/SPEC.md`.

**Delivery shape:** medium · epic + two tasks · read routes and webhook stages are each a reviewable extraction, and ack ordering makes the webhook worth its own reviewer.

## Problem and evidence

`createRelayHandler` (`relay/server.ts:562`) is 613 lines: 183 lines of wiring and a 430-line returned arrow (`:745`–`:1174`) that branches for health, `/api/events`, `/api/redrive`, the console, `/api/operator/*` and `/hooks/gitlab`. The re-drive route landed in that body after the first spec was written, the same way every route before it landed. Three auth rules (webhook token, console session, relay bearer) sit in one code path.

Four ack sites write the 204 in the body: `:970`, `:979`, `:1022` and the guarded `:1125`. Eleven JSON replies spell out their own status and content type inline. The console already has `sendJson` / `sendHtml` (`relay/console/app.ts:854` / `:866`), private to that module, setting `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` that the relay's inline JSON replies do not set. `relay/server.test.ts` is 4,350 lines because every route is reachable only through the assembled handler.

## What the epic delivers

- One relay reply module holding `sendJson`, `sendText`, `sendHtml` and `ackOnce`, shared by the relay routes and the console. Each helper writes the same headers its call site writes today; the console keeps `no-store` and `nosniff` by passing them, not by the helper adding them.
- Six route-group handlers with the console's shape, each reading as its own authority, answer timing and failure path:
  - health: `GET /health`, no auth;
  - events: `GET /api/events`, webhook token, fail closed;
  - re-drive: `POST /api/redrive`, webhook token, fail closed, delegating request handling to `relay/redrive.ts`;
  - console: every path the console claims — the existing `handleConsole` is mounted by the list, not rewritten;
  - operator: `/api/operator/*`, relay bearer or console session, including the 404 fallback; `handleOperatorStart` and the operator list routes keep their signatures;
  - webhook: `POST /hooks/gitlab`, webhook token, fail closed.
- The webhook transaction as named stages: `authenticate`, `ensureHook`, `handlePush`, `promptSubscriptions`, `handleIssueSync`, `handleAgentEvent`, with `ackOnce` as the one 204 home. Some stages end the event (push after its sync, issue sync after its reply) and some do not: a `pipeline` event prompts subscriptions **and** still reaches issue sync and agent dispatch, and a subscribed `merge_request` prompts the operator and still falls through to dispatch carrying that prompt line. The stage order preserves that fallthrough, which is why the guarded ack (`!headersSent`) stays the one home for the agent stage. `handleAgentWebhook` stays the dispatch body in `relay/server.ts`, injected into the webhook handler by the wiring rather than imported by it — the handler module is imported by `server.ts` and must not import back for the dispatch entry point.
- `createRelayHandler` reduced to its wiring and the ordered router, with no route branch in it.
- Each group's tests moved out of `relay/server.test.ts` to a file beside its handler, assertions unchanged, harness shrunk.
- The image copies every module the server reaches, with `relay/dockerfile.test.ts` covering the new route module files and the `relay/routes/` directory.

## Out of scope

- Any route, method, status code, header or body change; no new endpoint.
- Any change to who may call what: same tokens, fail-closed rules and session gate.
- `handleAgentWebhook` and its helpers: they stay in `relay/server.ts`. Only the transaction around them moves.
- `relay/redrive.ts` request handling and `relay/console/app.ts` routes and boundary; only the console's two private reply helpers move to the shared module.
- The dispatch mechanism seams (`relay/dispatch.ts`), the observability ring, the event log and the dashboard renderer.
- Adding the console's `no-store` / `nosniff` pair to relay replies (a separate declared delta if wanted).

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | Every read route answers from its own handler | — | health, events, re-drive, console and operator each have a `(req, res, url) => Promise<boolean>` handler; replies and the 204 go through one shared helper; `createRelayHandler` returns an ordered list; their tests live beside the handlers |
| 2 | The webhook runs as named stages with one ack home | 1 | `POST /hooks/gitlab` authenticates and then runs `ensureHook`, `handlePush`, `promptSubscriptions`, `handleIssueSync`, `handleAgentEvent` from one readable function, each stage ending the event or falling through as today, the dispatch body injected by the wiring, acking through the shared `ackOnce`; webhook tests live beside it |

Task boundaries:

- Task 1 owns the shared reply/ack module, the console's two private helpers pointing at it, the five non-webhook groups, the ordered router and the route order tests. It leaves the webhook branch in place as the last handler.
- Task 2 owns the webhook group and its stage order, body parse and failure handling, the ack moments and the webhook tests. It does not change `handleAgentWebhook`'s body, and it passes that body (plus the webhook's wiring closures) in from `createRelayHandler`.

Why this order: the webhook's ack moves to the shared `ackOnce`, which task 1 adds and uses for the three direct sites. Task 2 then replaces the guarded fourth site and preserves the ack-order tests. Both tasks touch `relay/server.ts`, so they ship one at a time.

## Risks that shape the split

- **Ack ordering is behaviour.** Task 2 adds or keeps a per-stage ack assertion before moving each stage; the push ack must still happen before the sync and before the documenter trigger, and the documenter trigger must stay un-awaited in the request path. The push ack, the subscription ack and the guarded agent ack are three different moments (push acks before sync and returns; subscriptions ack before the store read and fall through; the agent stage acks only when nothing has answered yet), and a subscription-prompted MR must still produce exactly one 204. `ackOnce` must therefore accept the guarded call's case without rewriting it into an unconditional write.
- **The stages fall through, they do not chain by return value.** Only push and issue-sync end the event. A `pipeline` event prompts subscriptions and must still reach the CI wake; a subscribed `merge_request` prompts and still dispatches with its prompt line. Task 2 pins each of those two continuations with a test before moving the stage, so a "handled → stop" reading of the new stage function cannot silently drop a wake.
- **The webhook group needs wiring closures, not imports.** Today the webhook branch calls `ensureWebhookOnce`, `syncPushFromRef`, `buildDispatchDeps`, the subscription readers/prompters, `handleAgentWebhook` and the observability recorder, all built in `createRelayHandler` or defined in `relay/server.ts`. Task 2 hands them to the webhook handler through its wiring object; importing `relay/server.ts` from the handler module is a cycle and breaks "route modules do not import the module that imports them".
- **The webhook failure path stays its own.** Body-parse and unexpected failures answer 400 when nothing has been sent yet; a missing project id answers 500 with a plain body; a missing `GITLAB_TOKEN` before a sync pipeline answers 500. These belong to the webhook handler in task 2 and are tested there, not assumed from the outer try/catch.
- **Route order is behaviour.** Health, events and re-drive answer before the console; the console claims `/` and its own `/api/*`; the operator prefix answers 401 rather than falling through; the webhook path is matched before the unknown-route 404, which is last. Existing tests pin the sequence; task 1 keeps the list in that order.
- **`RelayDeps` is the test contract.** Each handler takes what it needs from the deps object it is handed; an extraction that reads `env` directly breaks the seam silently.
- **The operator gate calls `consoleSession` per request.** Task 1 preserves the call site and failure path; the 401-not-404 rule for the whole prefix is deliberate.
- **Reply headers differ between callers.** The shared helper must not add the console's `no-store` / `nosniff` to relay routes. Task 1 pins both header sets.
- **The Dockerfile copies relay modules by name.** `relay/dockerfile.test.ts` walks the server's imports; each task updates the image copy list in the same change, copying `relay/routes/` as a directory the way `relay/console` is copied.
- **No assertion is weakened or deleted.** Each task compares the moved assertion set before and after; an assertion that has to change is a declared behaviour delta.

## Acceptance criteria

- Every existing request to `/health`, `/api/events`, `/api/redrive`, `/api/operator/*`, `/hooks/gitlab` and the console paths gets the same status, headers and body as before, including the operator prefix's 401 and the console's `no-store` / `nosniff` pair.
- `createRelayHandler` wires its deps and returns an ordered list of group handlers; its returned function holds no route branch.
- Each of health, events, re-drive, console, operator and webhook has a handler of the form `(req, res, url) => Promise<boolean>`, and reading one tells who may call it, when it answers and what it does on failure.
- The webhook's stages appear as named functions called in order from one function; a missed ack is visible as a missing `ackOnce` call rather than an absent `writeHead`.
- One ack helper exists for the relay routes; no relay route writes a bare `writeHead(204)` outside it. The console's sign-out 204 carries `Set-Cookie` and is not an ack, so it stays as it is rather than being forced through `ackOnce`.
- A `pipeline` event still prompts its subscriptions and then reaches the CI wake; a subscribed `merge_request` still prompts and then dispatches, with one 204 for the whole event.
- Routed JSON replies go through the shared helper, shared with the console rather than copied, and each reply keeps the headers it sent before.
- `relay/dockerfile.test.ts` passes: every module the server reaches is copied into the image.
- An MR carrying either task shows no test assertion about a path, status, header or body weakened or deleted.
- `npm run check:types`, `npm run lint` and `npm test` pass, and `tests/workflow.integration.ts` passes on the default-branch pipeline.

## Proof

- Before and after at each task: `wc -l relay/server.ts` and the length of `createRelayHandler` (1,830 and 613 today, 183 wiring plus 430 routing), reported in the MR.
- The route-group test files beside each handler; the total assertion count stays the same or grows, reported in the MR.
- The integration run that drives webhook → Rig → note is named in the webhook task's MR with its result.
- Task 2 reports the per-stage ack and fallthrough tests by name: push acks before sync, subscription acks once, pipeline prompt continues to the wake, subscribed MR prompts and dispatches, and the three webhook failure answers (400 parse, 500 missing project id, 500 missing token).
- `relay/dockerfile.test.ts` result in each task's MR, including that `relay/routes/` is copied as a directory.

## Open decisions

None.
