---
title: Every read route answers from its own handler
status: "status::draft"
kind: task
parent: relay-handler-seams
spec: relay-handler-seams
source_mr_iid: 320
split_from_mr_iid: 320
mr_iid: 396
---
# Every read route answers from its own handler

**Outcome:** health, `/api/events`, `/api/redrive`, the console and `/api/operator/*` each answer from a handler of the form `(req, res, url) => Promise<boolean>`; one shared reply module owns the relay replies and the 204 ack and is also what the console uses; `createRelayHandler` keeps returning the request handler `(req, res) => Promise<void>` that composes those group handlers in today's order, with the webhook left in place as the last route handler and the unknown-route 404 last.
**Epic:** [Give each relay route its own handler](../../epics/relay-handler-seams/plan.md), task 1 of 2. Read the epic first; it carries the route table, the risks and the delivery shape.
**Spec:** `.slopkit/specs/relay-handler-seams/SPEC.md`, background only. Its route list and counts predate the forge port, stored connections and hosted mode; the epic's numbers and routes supersede it.

## Problem and evidence

`createRelayHandler` (`relay/server.ts:708`) is 730 lines: 256 lines of wiring (`:708` to `:963`) and then a 473-line returned function (`:964` to `:1436`) that branches for health, `/api/events`, `/api/redrive`, the console, `/api/operator/*` and the webhook. Each read route's authority, answer moment and failure path is only legible by reading the whole function, and `relay/server.test.ts` reaches every one of them only through the assembled handler (4,786 lines, 192 cases).

The replies have no home either: ten constructed JSON replies in the returned function spell out status and content type inline, and the console keeps its own private `sendJson` / `sendHtml` (`relay/console/app.ts:945`, `:957`) that add `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` while the relay's inline replies add neither. The console already has the handler shape this epic wants, a function that answers a boolean and lets the caller continue, so the read routes can take that shape without a framework.

`createRelayHandler`'s result is consumed as `(req, res) => Promise<void>`: `createRelayRouter` names it `RelayHandler = ReturnType<typeof createRelayHandler>` and the server entry calls it. That contract stays.

## In scope

- One relay reply module holding `sendJson`, `sendText`, `sendHtml` and `ackOnce`, placed so route modules can use it without importing `relay/server.ts`. The console's two private helpers point at it rather than keeping copies.
- Each helper writes the same headers its call site writes today. The console keeps `no-store` and `nosniff` by passing them, not by the helper adding them; relay routes do not gain those headers. A reply that writes no `Content-Type` today, such as the unknown-route 404, still writes none.
- `ackOnce(res)` writes the 204 only when nothing has started the response, which is the guarded call at the agent stage today. This task brings the helper into being; task 2 gives it its five relay callers.
- Five route-group handlers, each owning one boundary and returning whether it answered:
  - **health**: `GET /health`, no auth.
  - **events**: `GET /api/events`, webhook token `x-gitlab-token`, fail closed when unset.
  - **re-drive**: `POST /api/redrive`, same webhook token, fail closed; request handling stays in `relay/redrive.ts` and is delegated to.
  - **console**: every path the existing `handleConsole` claims (`/auth/*`, `/api/session`, `/api/inbox`, `/api/task*`, `/api/specs`, `/api/projects`, `/api/state`, `/debug`, `/`), mounted as it is rather than rewritten.
  - **operator**: `/api/operator/*`, covering `env`, `projects`, `mrs`, `start`, the no-JS form reply, and the 404 JSON for an unknown path under the prefix. The relay bearer or console session gate covers the whole prefix, so an unauthenticated request gets 401 before any 404. `handleOperatorStart` and the list routes keep their signatures.
- `createRelayHandler` builds the ordered list once, in today's sequence: health, events, re-drive, console, operator, webhook, unknown-route 404 last. Its returned request handler awaits each until one returns true. It holds no route branch for the five groups afterwards. The webhook branch stays for this task as the last route handler; it answers false when the method or path is not the configured hook path, so the final 404 handler writes the same `not found` response as today. Its stages and bare 204s stay until task 2.
- Each group's tests move out of `relay/server.test.ts` to a file beside its handler, with the harness shrunk and the existing assertions unchanged. New assertions pin the route order, the auth-before-404 rule and the header sets, because no test fixes those today. `relay/router.test.ts` stays as it is.
- The image copies every module the server reaches, copying the new route directory as a directory the way `relay/console` is copied, and `relay/dockerfile.test.ts` covers the new files and the directory.

## Out of scope

- The webhook route, its per-forge authentication, its stages, its five 204 sites and its tests. Task 2 owns those. The webhook branch stays in place here, and its bare `writeHead(204)` sites remain until task 2.
- Any change to a path, method, status code, header or body; any new endpoint; any change to which forge serves which path.
- Any change to who may call what: same tokens, fail-closed rules and session gate.
- `createRelayRouter` (the outer connection router and its hosted routes) is untouched.
- `relay/redrive.ts` request handling, `relay/console/app.ts` routes and boundary, hosted admin routes and console views.
- `handleOperatorStart`, the operator list routes and `handleAgentWebhook` and its helpers.
- Adding the console's `no-store` / `nosniff` pair to relay replies.

## Risks and unknowns

- **Route order is behaviour.** Health, events and re-drive answer before the console; the console claims `/` and its own `/api/*` paths; the operator prefix answers 401 rather than falling through and 404s only after auth; the webhook path is matched before the unknown-route 404. No test pins that sequence today. The check: new route-order tests send a path each earlier handler claims, an unauthenticated unknown operator path, an authenticated unknown operator path, and a path nobody claims, in both env and connection-shaped inputs.
- **Header maps are not uniform.** `/health` sets `Content-Type: text/plain`; relay JSON replies set only `Content-Type: application/json`; the operator no-JS form page sets only `Content-Type: text/html; charset=utf-8`; the unknown-route 404 sets no `Content-Type`; console JSON and HTML add `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. A helper that defaults a header, adds a charset or adds the console pair changes a response. The check: exact header-map assertions for one reply of each shape, from a relay route and from the console.
- **Auth checks could move during the extraction.** `webhookTokenRefusal` reads the env token and fails closed when unset; the operator gate checks the bearer then the console session before matching any operator path; console routes gate themselves. An extraction that reads a token from deps, or checks after matching a path, could answer a route it refuses today. The check: the moved auth tests plus a new case for an unauthenticated unknown operator path, and a connection-shaped env that carries its own token.
- **`RelayDeps` is the test contract.** An extraction that reads `env` directly, or reaches past the deps object it is handed, breaks the seam silently. The check: the moved tests build handlers through the deps object with no real env; an extraction that ignores it fails them.
- **A connection-scoped handler sees a connection-scoped env.** A stored-connection handler is built with connection deps and an env naming the forge kind, host and tokens; an extraction that reads the env forge directly breaks the handler the outer router builds. The check: the moved tests cover a connection-shaped env as well as the plain one.
- **The operator gate calls `consoleSession` per request.** Keep the call site and failure path; the 401-not-404 rule for the whole prefix is deliberate. The check: an unauthenticated request to an unknown operator path still gets 401.
- **The Dockerfile copies relay modules by name.** A new route module the image does not copy is a runtime "module not found" only the deploy sees. The check: `relay/dockerfile.test.ts` walks the server's imports and must pass with the new directory copied as a directory.
- **Moved tests must keep their cleanup.** The shared fixtures (`mockReqRes`, `mockRuntimeClient`, `postHook`, `callPanel`) and the per-file observability reset live in the one test file today; a moved file that omits the reset can pass alone and fail with other cases. The check: the full suite, run twice, and the moved case count by describe staying the same or growing.
- **No assertion is weakened or deleted.** Each move compares the moved assertion set before and after; an assertion that has to change is a declared behaviour delta and should not arise in this task.

## Dependencies

None to land first. Task 2 (the webhook stages) is blocked by this one: it uses the shared reply/ack module and appends its handler to the ordered list. Both tasks touch `relay/server.ts`, so they ship one at a time.

## Approach

Give each group the console's existing shape, an async function that returns whether it answered, and keep `createRelayHandler`'s public result as the request handler `(req, res) => Promise<void>`. Inside that function, build the ordered list once at construction and await each handler until one returns true; building it per request would recreate the operator caches, console session store and observability ring on every call. That needs no new dependency and keeps `RelayDeps` as the only injection point tests know. The reply helpers live in a relay module of their own because the route modules must not import the module that imports them; the console passes its two extra headers through arguments so its call sites read the same and a relay route gains nothing. The console group mounts `handleConsole` rather than rewriting it.

Rejected: a `{method, path, handler}` router table, which is more indirection than seven steps earn and would encode the console's path set twice. Rejected: changing `createRelayHandler` to return the list directly, which would break `createRelayRouter` and the server entry. Rejected: leaving the read routes in the returned arrow and only extracting the webhook, which would leave the bulk of the branching in place.

## Acceptance criteria

- Given any existing request to `/health`, `/api/events`, `/api/redrive`, `/api/operator/*` or a console path, the response has the same status, headers and body as before this task, including the operator prefix's 401 before any 404, the console's `no-store` / `nosniff` pair, the plain `Content-Type` of health and the operator form page, and the absent `Content-Type` of the unknown-route 404.
- Given an unauthenticated request to any path under `/api/operator/`, including an unknown one, the answer is 401; given an authenticated request to an unknown operator path, the answer is the 404 JSON after the gate.
- Each of health, events, re-drive, console and operator is a handler of the form `(req, res, url) => Promise<boolean>` that answers whether it claimed the request, and reading one shows who may call it, when it answers and what it does on failure.
- `createRelayHandler` still returns the request handler `(req, res) => Promise<void>` that `createRelayRouter` and the server entry call. It wires its deps, builds the ordered list once in today's order (health, events, re-drive, console, operator, webhook, unknown-route 404) and runs each until one answers true; the returned function holds no route branch for the five groups.
- Given the same JSON, text and HTML reply bodies from a relay route and from the console, each keeps today's headers; one shared helper serves both.
- `ackOnce` writes 204 only when no response has started, and writes nothing when one has; a relay route that writes a bare 204 outside it is a defect in task 2's scope, not something this task introduces.
- `/api/redrive` request handling is still owned by `relay/redrive.ts`, and the console still claims exactly its existing paths.
- Each group's tests live beside its handler with the existing assertions unchanged, and the moved counts stay the same or grow; `relay/router.test.ts` and `createRelayRouter` are unchanged.
- `relay/dockerfile.test.ts` passes: every module the server reaches is copied into the image and the new route directory is copied as a directory.
- `npm run check:types`, `npm run lint` and `npm test` pass, and `tests/workflow.integration.ts` passes on the default-branch pipeline.

## Proof

- Before and after, in the MR: `wc -l relay/server.ts` (2,794 today), `createRelayHandler`'s length (730 today: 708 to 1437, 256 wiring and 473 in the returned function), and `relay/server.test.ts` (4,786 lines / 192 cases today). `createRelayRouter` and `relay/router.test.ts` (601 lines / 25 cases) reported unchanged.
- The route-group test files beside each handler; the moved case count by describe and the total stay the same or grow, reported in the MR.
- Named tests pinning route order (health, events, re-drive, console, operator 401 then 404, unknown-route 404), the exact header map for each reply shape, the unauthenticated unknown operator path, and the connection-shaped env for the handler the outer router builds.
- `relay/dockerfile.test.ts` result, including that the new route directory is copied as a directory.
- `npm run check:types`, `npm run lint`, `npm test`, and the default-branch integration pipeline.

## Open decisions

None.
