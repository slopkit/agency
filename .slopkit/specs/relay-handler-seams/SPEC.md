---
mr_iid: 308
---
# Give each relay route its own handler

`createRelayHandler` (`relay/server.ts:562`) builds its dependency objects in 183 lines
(`relay/server.ts:562`–`:744`), then returns a single async function of 430 lines
(`relay/server.ts:745`–`:1174`) that answers health, the CI event read, the nightly re-drive
route, the console, the operator start routes, and the whole GitLab webhook pipeline. Every new
route and every new webhook stage since the console landed has been another branch inside that one
body; the re-drive route was added this way after this spec was first written.

The relay works. The problem is that each route's authority, each ack, and each failure mode is
only legible by reading the whole function, and only testable through it.

This refreshes the merged `relay-handler-seams` spec (!171), which was never planned or
implemented. Every line reference below was re-read against today's tree, and the route that landed
after it — the nightly re-drive — is now part of the problem instead of absent from it.

## What exists today

- The routing body is the returned arrow (`relay/server.ts:745`–`:1174`). It handles:
  - `GET /health` (plain text for probes);
  - `GET /api/events` (CI's read, gated by `x-gitlab-token`, fail-closed when the token is unset);
  - `POST /api/redrive` (the nightly re-drive's one wake; the same token gate, then a delegation to
    `serveRedriveRequest` in `relay/redrive.ts`, which owns the request handling);
  - everything the console owns, via `handleConsole(req, res, url)`;
  - `/api/operator/` — a bearer-or-console-session gate, then `env`, `projects`, `mrs`, `start`,
    a 404 fallback, and the no-JS form reply;
  - `POST /hooks/gitlab` — token check, `ensureWebhook`, push sync plus documenter dispatch,
    subscription prompts, issue-sync pipeline creation, and agent dispatch.
- `RelayDeps` (`relay/server.ts:134`) is the test seam: every side effect is injectable, and
  `relay/server.test.ts` (4,350 lines) exercises routes through the assembled handler.
- The handler's production side effects already have a home: `relay/env-deps.ts` owns the defaults
  it wires, and `docs/checks.md` names it. The dispatch mechanisms this spec once sat beside —
  silence detection, session lifecycle, prompt assembly — moved to their own modules in !243, so
  the handler now reaches dispatch through `relay/dispatch.ts` and its mechanism modules.
- `relay/console/app.ts` still has the smaller shape this spec wants: a handler that returns
  `boolean` ("I handled this") and lets the caller continue. Its reply helpers are private:
  `sendJson` at `relay/console/app.ts:854` and `sendHtml` at `:866`, and both set
  `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; the relay's inline JSON replies
  set neither.
- Four ack sites (`relay/server.ts:970`, `:979`, `:1022`, `:1125`) and one repeated idea: ack
  before work that can outlive GitLab's ~10 s webhook timeout, and ack exactly once. Three sites
  write the 204 directly; the fourth guards with `if (!res.headersSent)`.
- Eleven JSON replies, each spelling its own status and content type inline in the routing body
  (`relay/server.ts:762`, `:772`, `:785`, `:818`, `:828`, `:838`, `:854`, `:866`, `:887`, `:906`,
  `:1110`). The console already has `sendJson` / `sendHtml` for the same job, private to that
  module.
- `handleAgentWebhook` (`relay/server.ts:1352`–`:1813`, 462 lines) is the body the webhook's last
  stage calls. It is dispatch logic, not routing, and this spec leaves it where it is.
- The image's file list is already watched: `relay/dockerfile.test.ts` walks `server.ts`'s local
  imports and fails when a module the server reaches is not copied. A new route module is caught by
  `npm test`, not by the deploy.

## What goes wrong without this

1. **A new route is a change to everyone's function.** The operator start routes, `/api/events`,
   the form fallback, and the re-drive route were each added inside the same body. A reviewer
   cannot see one route's authority without reading the other routes, and three different auth
   systems (relay bearer, console cookie, webhook token) sit in the same code path. The re-drive
   route landing here after this spec was written is the cost arriving on schedule.
2. **The ack rule is maintained by memory.** A missed ack is a GitLab delivery failure, and four
   in a row auto-disable the hook. The rule is currently three comments and one `headersSent`
   guard; a new stage that does slow work is one forgotten line from breaking hook delivery.
3. **Route tests cost a whole relay.** Testing that `/api/operator/env` rejects an anonymous caller
   means assembling the handler, the console deps, the caches, and a session store — which is why
   the test file is more than twice the module's length.
4. **The webhook's stages are interleaved with response writing.** Push ack, subscription ack,
   issue-sync reply, and agent ack each pick their own moment; reading "what happens for a push"
   means following one branch across 200 lines of unrelated route code.

## Target structure

One route group per boundary, each a handler with the console's existing shape —
`(req, res, url) => Promise<boolean>` — mounted by a router that reads as an ordered list:

| Group | Owns | Auth |
|---|---|---|
| health | `GET /health` | none |
| events | `GET /api/events` | webhook token, fail-closed |
| redrive | `POST /api/redrive` | webhook token, fail-closed |
| console | everything the console claims | console session |
| operator | `/api/operator/*`, including the no-JS reply | relay bearer or console session |
| webhook | `POST /hooks/gitlab` | webhook token, fail-closed |

Inside the webhook group, named stages called in order by one readable function:
`authenticate`, `ensureHook`, `handlePush`, `promptSubscriptions`, `handleIssueSync`,
`handleAgentEvent`. The ack rule gets one home — an `ackOnce(res)` helper — and every slow stage
calls it instead of writing its own 204.

The webhook group keeps the request handling `handleAgentWebhook` already owns: the extraction
moves the transaction that surrounds it (token check, body read, project resolution, the stage
order, the ack moments), not the dispatch body.

`createRelayHandler` keeps the wiring it already does (observability ring, console deps, caches,
session lookup, operator list routes) and becomes the router over the six groups. The target is
the shape, not a line count: the routing body is an ordered list of group handlers with no route
logic in it, and `createRelayHandler` falls from 613 lines today to the wiring block plus that
list (about 200 lines, because the wiring block is 183 today and stays).

Replies go through small helpers (`sendJson`, `sendText`, `sendHtml`) shared by the relay routes and
the console. They live in a relay module of their own rather than in `relay/server.ts`, because the
route modules must not import the module that imports them. Each helper writes exactly the headers
its call site writes today: the console's `no-store` / `nosniff` pair becomes an argument or stays
with the console, because adding those two headers to a relay route is a response-header change,
not part of a structural move. If those headers should be added, that is a separate declared
delta.

`ackOnce(res)` has the same problem, so it lives beside them: it writes the 204 only when no
response has started, which is exactly what the guarded call site at `relay/server.ts:1125`
already does by hand.

## Why this shape, and not a class or a framework

The handler is already a closure over deps; the smallest move that gives each boundary its own
seam is a function returning a `boolean`. That matches `createConsoleHandler`, needs no new
dependency, and keeps `RelayDeps` as the only injection point tests know. A router table of
`{method, path, handler}` would be more indirection than the route count earns.

## Migration order

Each step ships on its own, with the existing tests green and no path, status, body, or header
changed.

1. Add a relay reply module with `sendJson`, `sendText`, `sendHtml`, and `ackOnce`; point the
   console's two private copies at it. A helper preserves its call site's current headers, so the
   console keeps its `no-store` / `nosniff` pair through an argument. No route moves yet.
2. Extract health, `/api/events`, and the `/api/redrive` route match into `relay/routes/status.ts`;
   the router delegates to it. The re-drive request handling stays in `relay/redrive.ts`.
3. Extract the operator group into `relay/routes/operator.ts`, including the gate and the 404
   fallback. `handleOperatorStart` and `createOperatorListRoutes` keep their signatures.
4. Extract the webhook into `relay/webhook.ts` as authentication plus the named stages. Keep
   `handleAgentWebhook` in `relay/server.ts` untouched; move only the transaction that surrounds
   it, including the ack moments.
5. Reduce `createRelayHandler` to wiring plus the ordered router.
6. As each extraction lands, move that group's tests out of `relay/server.test.ts` into a file
   beside the route. Assertions move unchanged; only the harness shrinks.

## Risks

- **Ack ordering is behaviour.** Moving an ack changes how GitLab sees the delivery. The order is
  pinned by `relay/server.test.ts` and by `tests/workflow.integration.ts`; add the per-stage ack
  assertion before moving the stage, not after.
- **`RelayDeps` is a contract with the tests.** Every extraction must take its dependencies from
  the deps object it is handed; an extraction that reads `env` directly breaks the seam silently.
- **The operator gate calls `consoleSession` per request.** Keep the call site and its failure
  path identical; the "401 rather than 404 for the whole prefix" rule is deliberate.
- **The push branch acks before the documenter trigger and returns before it.** A tidy-up that
  awaits that trigger in the request path reintroduces the delivery timeouts the comment warns
  about.
- **Route order is behaviour.** Health, events, and re-drive answer before the console; the console
  claims `/` and its own `/api/*` paths; the operator prefix then answers 401 rather than falling
  through to 404; the unknown-route 404 is last. The ordered router keeps that sequence, and the
  existing tests are what say so.
- **Reply headers differ between the two callers.** The console's helpers send `Cache-Control:
  no-store` and `X-Content-Type-Options: nosniff`; the relay's inline JSON replies send neither.
  The shared helper must not quietly add them to a relay route.
- **`relay/Dockerfile` copies relay modules by name** (`relay/Dockerfile:9`–`:16`). A new route
  module that the image does not copy is a runtime "module not found" that only the deploy sees, so
  `relay/dockerfile.test.ts` walks the server's imports and fails on it. A new `relay/routes/`
  directory is copied as a directory in the same MR, the way `relay/console` is.

## Non-goals

- No route, method, status code, header, or body changes. No new endpoint.
- No change to who may call what: same tokens, same fail-closed rules, same session gate.
- The dispatch mechanism seams are already delivered (!243); this spec does not revisit
  `relay/dispatch.ts`, whose entry point is now a thin wrapper over those modules.
- `handleAgentWebhook` and the helpers around it stay in `relay/server.ts`; only the transaction
  that answers the hook, including its ack moments, moves. `relay/server.ts` still holds dispatch
  logic after this work, and its line count is not the measure of success.
- `relay/redrive.ts` keeps its request handling; only the route match and its delegation move.
- `relay/console/app.ts` keeps its routes and its boundary; only its two private reply helpers
  move to the shared module.
- The observability ring, the event log, and the dashboard renderer are untouched.

## Delivery shape

- **Size: medium.** One subsystem — the relay's HTTP boundary — with no behaviour change.
- **Shape: one epic, split into tasks when the epic merges.** The epic plan picks the final task
  list; the natural seam is read routes versus webhook stages.
- **Rationale:** the extraction is mechanical but ack ordering is behaviour, so the webhook wants
  its own reviewer rather than sharing an MR with a 400-line move.

Indicative task seams, for the epic plan to confirm or reshape:

| Seam | Scope |
|---|---|
| read routes | Reply and ack helpers; health/events/redrive/operator groups; the ordered router; those groups' tests move beside them |
| webhook stages | Webhook authentication and the six named stages, one ack home; the webhook tests move beside it |

The test moves ride with their extraction; a tests-only task would be padding.

## Acceptance criteria

- The returned router is an ordered list of group handlers and contains no route logic.
- `createRelayHandler` wires its deps and returns that list; the routing body no longer holds a
  route branch. It shrinks to the wiring block (183 lines today) plus the list.
- Health, events, redrive, operator, and webhook each live in a handler of their own with the
  `(req, res, url) => Promise<boolean>` shape; the webhook's stages are named functions called in
  order.
- One ack helper; no direct `writeHead(204)` outside it.
- Routed JSON replies go through one helper, shared with the console rather than copied, and each
  reply keeps the headers it sent before.
- `relay/dockerfile.test.ts` passes: every module the server reaches is in the image.
- Reading one route group tells you who may call it, when it answers, and what it does on failure.
- `npm run check:types`, `npm run lint`, and `npm test` pass; `tests/workflow.integration.ts` passes
  on the default-branch pipeline.
- No test assertion about a path, status, header, or body is weakened or deleted to make the move
  pass.

## Proof

- Before and after: `wc -l relay/server.ts` (1,830 today) and the length of `createRelayHandler`
  (613 today: 183 wiring and 430 routing), reported in the implementing MR.
- The server test file splits per route group; its total assertion count stays the same or grows.
- The integration run that drives webhook → Rig → note is the behavioural check, named in the MR
  with its result.
