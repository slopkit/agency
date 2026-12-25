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

**Outcome:** health, `/api/events`, `/api/redrive`, the console and `/api/operator/*` each answer from a handler of the form `(req, res, url) => Promise<boolean>`; one shared reply module owns the relay replies and the 204 ack and is also what the console uses; `createRelayHandler` wires its deps and returns those handlers as an ordered list in today's order, with the webhook left in place as the last handler.
**Epic:** [Give each relay route its own handler](../../epics/relay-handler-seams/plan.md) — task 1 of 2. Read the epic first; it carries the route table, the risks and the delivery shape.
**Spec:** `.slopkit/specs/relay-handler-seams/SPEC.md` — background only. Its route list and counts predate the forge port, stored connections and hosted mode; the epic's numbers and routes supersede it.

## Problem and evidence

`createRelayHandler` (`relay/server.ts:708`) spends 254 lines wiring deps and then returns one arrow function that branches for health, `/api/events`, `/api/redrive`, the console, `/api/operator/*` and the webhook. Each read route's authority, answer moment and failure path is only legible by reading the whole function, and `relay/server.test.ts` reaches every one of them only through the assembled handler (4,786 lines).

The replies have no home either: ten constructed JSON replies in the returned arrow spell out status and content type inline, and the console keeps its own private `sendJson` / `sendHtml` (`relay/console/app.ts:945`, `:957`) that add `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` while the relay's inline replies add neither. The console already has the handler shape this epic wants — a function that answers a boolean and lets the caller continue — so the read routes can take that shape without a framework.

## In scope

- One relay reply module holding `sendJson`, `sendText`, `sendHtml` and `ackOnce`, placed so route modules can use it without importing `relay/server.ts`. The console's two private helpers point at it rather than keeping copies.
- Each helper writes the same headers its call site writes today. The console keeps `no-store` and `nosniff` by passing them, not by the helper adding them; relay routes do not gain those headers.
- `ackOnce(res)` writes the 204 only when nothing has started the response, which is the guarded call at the agent stage today. This task brings the helper into being; task 2 gives it its five relay callers.
- Five route-group handlers, each owning one boundary and returning whether it answered:
  - **health** — `GET /health`, no auth.
  - **events** — `GET /api/events`, webhook token `x-gitlab-token`, fail closed when unset.
  - **re-drive** — `POST /api/redrive`, same webhook token, fail closed; request handling stays in `relay/redrive.ts` and is delegated to.
  - **console** — every path the existing `handleConsole` claims (`/auth/*`, `/api/session`, `/api/inbox`, `/api/task*`, `/api/specs`, `/api/projects`, `/api/state`, `/debug`, `/`), mounted as it is rather than rewritten.
  - **operator** — `/api/operator/*`: `env`, `projects`, `mrs`, `start`, the no-JS form reply, and the 404 JSON for an unknown path under the prefix; the relay bearer or console session gate covers the whole prefix, so an unauthenticated request gets 401 before any 404. `handleOperatorStart` and the list routes keep their signatures.
- `createRelayHandler` reduced to its wiring plus an ordered list of handlers in today's sequence: health, events, re-drive, console, operator, webhook, unknown-route 404 last. It holds no route branch for the five groups afterwards; the webhook branch stays as the last handler for this task.
- Each group's tests move out of `relay/server.test.ts` to a file beside its handler, with the harness shrunk and the assertions unchanged; the route-order and header behaviour is pinned. `relay/router.test.ts` stays as it is.
- The image copies every module the server reaches, copying the new route directory as a directory the way `relay/console` is copied, and `relay/dockerfile.test.ts` covers the new files and the directory.

## Out of scope

- The webhook route, its per-forge authentication, its stages, its five 204 sites and its tests — task 2 owns those. The webhook branch stays in place here, and its bare `writeHead(204)` sites remain until task 2.
- Any change to a path, method, status code, header or body; any new endpoint; any change to which forge serves which path.
- Any change to who may call what: same tokens, fail-closed rules and session gate.
- `createRelayRouter` (the outer connection router and its hosted routes) is untouched.
- `relay/redrive.ts` request handling, `relay/console/app.ts` routes and boundary, hosted admin routes and console views.
- `handleOperatorStart`, the operator list routes and `handleAgentWebhook` and its helpers.
- Adding the console's `no-store` / `nosniff` pair to relay replies.

## Risks and unknowns

- **Route order is behaviour.** Health, events and re-drive answer before the console; the console claims `/` and its own `/api/*` paths; the operator prefix answers 401 rather than falling through and 404s only after auth; the webhook path is matched before the unknown-route 404. The check that exposes a reorder: the route-order tests pin both a path each earlier handler claims and the unknown-route 404 in both env and hosted-shaped inputs.
- **Reply headers differ between callers.** A helper that adds `no-store` / `nosniff` for everyone changes relay responses; one that drops them changes the console's. The check: header assertions for both a relay JSON reply and a console reply, and the same for text and HTML.
- **`RelayDeps` is the test contract.** An extraction that reads `env` directly, or reaches past the deps object it is handed, breaks the seam silently. The check: the moved tests build handlers through the deps object with no real env; an extraction that ignores it fails them.
- **A connection-scoped handler sees a connection-scoped env.** A stored-connection handler is built with connection deps and an env naming the forge kind, host and tokens; an extraction that reads the env forge directly breaks the handler the outer router builds. The check: the moved tests cover a connection-shaped env as well as the plain one.
- **The operator gate calls `consoleSession` per request.** Keep the call site and failure path; the 401-not-404 rule for the whole prefix is deliberate. The check: an unauthenticated request to an unknown operator path still gets 401.
- **The Dockerfile copies relay modules by name.** A new route module the image does not copy is a runtime "module not found" only the deploy sees. The check: `relay/dockerfile.test.ts` walks the server's imports and must pass with the new directory copied as a directory.
- **No assertion is weakened or deleted.** Each move compares the moved assertion set before and after; an assertion that has to change is a declared behaviour delta and should not arise in this task.

## Dependencies

None to land first. Task 2 (the webhook stages) is blocked by this one: it uses the shared reply/ack module and appends its handler to the ordered list. Both tasks touch `relay/server.ts`, so they ship one at a time.

## Approach

Give each group the console's existing shape — a function that answers a boolean — and have `createRelayHandler` return an ordered array of them after the unknown-route 404 as the last step. That needs no new dependency and keeps `RelayDeps` as the only injection point tests know. The reply helpers live in a relay module of their own because the route modules must not import the module that imports them; the console passes its two extra headers through arguments so its call sites read the same and a relay route gains nothing. The console group mounts `handleConsole` rather than rewriting it.

Rejected: a `{method, path, handler}` router table, which is more indirection than seven steps earn and would encode the console's path set twice. Rejected: leaving the read routes in the returned arrow and only extracting the webhook, which would leave the bulk of the branching in place.

## Acceptance criteria

- Given any existing request to `/health`, `/api/events`, `/api/redrive`, `/api/operator/*` or a console path, the response has the same status, headers and body as before this task, including the operator prefix's 401 before any 404 and the console's `no-store` / `nosniff` pair.
- Given an unauthenticated request to any path under `/api/operator/`, including an unknown one, the answer is 401; given an authenticated request to an unknown operator path, the answer is the 404 JSON after the gate.
- Each of health, events, re-drive, console and operator is a handler of the form `(req, res, url) => Promise<boolean>` that answers whether it claimed the request, and reading one shows who may call it, when it answers and what it does on failure.
- `createRelayHandler` wires its deps and returns an ordered list of handlers in today's order — health, events, re-drive, console, operator, webhook, unknown-route 404 — and its returned function holds no route branch for the five groups.
- Given the same JSON, text and HTML reply bodies from a relay route and from the console, the relay keeps today's headers and the console keeps `no-store` and `nosniff`; one shared helper serves both.
- `ackOnce` writes 204 only when no response has started, and writes nothing when one has; a relay route that writes a bare 204 outside it is a defect in task 2's scope, not something this task introduces.
- `/api/redrive` request handling is still owned by `relay/redrive.ts`, and the console still claims exactly its existing paths.
- Each group's tests live beside its handler with the same assertions as before, and the moved counts stay the same or grow; `relay/router.test.ts` and `createRelayRouter` are unchanged.
- `relay/dockerfile.test.ts` passes: every module the server reaches is copied into the image and the new route directory is copied as a directory.
- `npm run check:types`, `npm run lint` and `npm test` pass, and `tests/workflow.integration.ts` passes on the default-branch pipeline.

## Proof

- Before and after, in the MR: `wc -l relay/server.ts`, `createRelayHandler`'s length, and `relay/server.test.ts` line and case counts; `createRelayRouter` and `relay/router.test.ts` reported unchanged.
- The route-group test files beside each handler; the moved case count by describe and the total stay the same or grow, reported in the MR.
- Named tests pinning route order (health, events, re-drive, console, operator 401-then-404, unknown-route 404), both header sets, and the connection-shaped env for the handler the outer router builds.
- `relay/dockerfile.test.ts` result, including that the new route directory is copied as a directory.
- `npm run check:types`, `npm run lint`, `npm test`, and the default-branch integration pipeline.

## Open decisions

None.
