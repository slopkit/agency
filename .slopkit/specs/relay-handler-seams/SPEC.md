---
mr_iid: 171
---
# Give each relay route its own handler

`createRelayHandler` (`relay/server.ts:1032`) builds its dependency objects, then returns a
single async function of about 560 lines that answers health, the CI event read, the console,
the operator start routes, and the whole GitLab webhook pipeline. Every new route and every new
webhook stage since the console landed has been another branch inside that one body.

The relay works. The problem is that each route's authority, each ack, and each failure mode is
only legible by reading the whole function, and only testable through it.

## What exists today

- The routing body is the returned arrow (`relay/server.ts:1161`–`:1592`). It handles:
  - `GET /health` (plain text for probes);
  - `GET /api/events` (CI's read, gated by `x-gitlab-token`, fail-closed when the token is unset);
  - everything the console owns, via `handleConsole(req, res, url)`;
  - `/api/operator/` — a bearer-or-console-session gate, then `env`, `projects`, `mrs`, `start`,
    a 404 fallback, and the no-JS form reply;
  - `POST /hooks/gitlab` — token check, `ensureWebhook`, push sync plus documenter dispatch,
    subscription prompts, issue-sync pipeline creation, and agent dispatch.
- `RelayDeps` (`relay/server.ts:96`) is the test seam: every side effect is injectable, and
  `relay/server.test.ts` (3,131 lines) exercises routes through the assembled handler.
- `relay/console/app.ts:101` already has a smaller version of the shape this spec wants: a handler
  that returns `boolean` ("I handled this") and lets the caller continue.
- Four ack sites (`relay/server.ts:1361`, `:1388`, `:1419`, `:1545`) and one repeated idea: ack
  before work that can outlive GitLab's ~10 s webhook timeout, and ack exactly once. Three sites
  write the 204 directly; the fourth guards with `if (!res.headersSent)`.
- A dozen JSON replies, each spelling its own status and content type inline. The console already
  has `sendJson` / `sendHtml` for the same job.

## What goes wrong without this

1. **A new route is a change to everyone's function.** The operator start routes, `/api/events`,
   and the form fallback were each added inside the same body. A reviewer cannot see one route's
   authority without reading the other four, and two different auth systems (relay bearer, console
   cookie, webhook token) sit in the same code path.
2. **The ack rule is maintained by memory.** A missed ack is a GitLab delivery failure, and four
   in a row auto-disable the hook. The rule is currently three comments and one `headersSent`
   guard; a new stage that does slow work is one forgotten line from breaking hook delivery.
3. **Route tests cost a whole relay.** Testing that `/api/operator/env` rejects an anonymous caller
   means assembling the handler, the console deps, the caches, and a session store — which is why
   the test file is larger than the module.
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
| console | everything the console claims | console session |
| operator | `/api/operator/*`, including the no-JS reply | relay bearer or console session |
| webhook | `POST /hooks/gitlab` | webhook token, fail-closed |

Inside the webhook group, named stages called in order by one readable function:
`authenticate`, `ensureHook`, `handlePush`, `promptSubscriptions`, `handleIssueSync`,
`handleAgentEvent`. The ack rule gets one home — an `ackOnce(res)` helper — and every slow stage
calls it instead of writing its own 204.

`createRelayHandler` keeps the wiring it already does (observability ring, console deps, caches,
session lookup, operator list routes) and becomes the router over the five groups. Target: under
150 lines, with the wiring block unchanged.

Replies go through small helpers (`sendJson`, `sendText`, `sendHtml`) shared by the relay routes;
the console's copies stay where they are unless a second consumer appears.

## Why this shape, and not a class or a framework

The handler is already a closure over deps; the smallest move that gives each boundary its own
seam is a function returning a `boolean`. That matches `createConsoleHandler`, needs no new
dependency, and keeps `RelayDeps` as the only injection point tests know. A router table of
`{method, path, handler}` would be more indirection than the route count earns.

## Migration order

Each step ships on its own, with the existing tests green and no path, status, body, or header
changed.

1. Add the reply helpers (`sendJson`, `sendText`, `ackOnce`) inside `relay/server.ts` and use them at
   the existing sites. No route moves yet.
2. Extract health and `/api/events` into `relay/routes/status.ts`; the router delegates to it.
3. Extract the operator group into `relay/routes/operator.ts`, including the gate and the 404
   fallback. `handleOperatorStart` and `createOperatorListRoutes` keep their signatures.
4. Extract the webhook into `relay/webhook.ts` as authentication plus the named stages. Keep
   `handleAgentWebhook` in `relay/server.ts` untouched for this step; move only the transaction that
   surrounds it, including the ack moments.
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

## Non-goals

- No route, method, status code, header, or body changes. No new endpoint.
- No change to who may call what: same tokens, same fail-closed rules, same session gate.
- `relay/dispatch.ts` stays as it is. `dispatchAgentWork` (about 330 lines) is the next structural
  target, not this one.
- `relay/console/app.ts` stays as it is; it already has one boundary.
- The observability ring, the event log, and the dashboard renderer are untouched.

## Acceptance criteria

- `createRelayHandler` is under 150 lines and its body is: build deps → route in order.
- Health, events, operator, and webhook each live in a handler of their own with the
  `(req, res, url) => Promise<boolean>` shape; the webhook's stages are named functions called in
  order.
- One ack helper; no direct `writeHead(204)` outside it.
- Routed JSON replies go through one helper.
- Every route's authority is stated in the file that serves it.
- `npm run check:types`, `npm run lint`, and `npm test` pass; `tests/workflow.integration.ts` passes
  on the default-branch pipeline.
- No test assertion about a path, status, or body is weakened or deleted to make the move pass.

## Proof

- Before and after: `wc -l relay/server.ts` and the length of `createRelayHandler`, reported in the
  implementing MR.
- The server test file splits per route group; its total assertion count stays the same or grows.
- The integration run that drives webhook → Rig → note is the behavioural check, named in the MR
  with its result.
