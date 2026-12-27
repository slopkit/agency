---
title: The outer relay router gets one handler per route group
kind: spec
---
# The outer relay router gets one handler per route group

## Problem Statement

`createRelayHandler` has one handler per route group from the
`relay-handler-seams` epic (`!320`), through its two merged tasks (`!396`,
`!397`), with `relay/reply.ts` and `relay/routes/types.ts` now on main. Its
outer sibling, `createRelayRouter`
(`relay/server.ts:1882`–`:2276`, 395 lines, in a 2,368-line file), is left as
it is there, on the stated ground that "a later spec can take the outer router
on its own". This is that spec.

The outer router holds four different jobs in one closure, all reachable only
through its returned `(req, res) => Promise<void>` function:

- **Stored connection hooks.** It resolves `POST /hooks/<forge>/<connection>`,
  builds and caches one env-scoped handler per connection (per repository for a
  GitHub App), rewrites the URL, replays the raw body, and answers 404, 503,
  413, 401, 400 and 204 on the way.
- **The hosted GitHub App's deliveries.** `POST /hooks/github/app` reads the
  body, checks the signature with the App's secret, parses the payload, decides
  an installation's admission or waitlist state, and routes any other delivery
  through the account, tenant, suspension and GitHub connection to a handler.
- **The hosted boundary.** It closes the env tenant's hooks and the
  cross-tenant routes with 404, and delegates `/api/hosted/*` to the hosted
  account routes when the relay is hosted.
- **The env tenant's handler.** Everything else falls through to
  `createRelayHandler`.

Two of those jobs are domain decisions, not HTTP plumbing: `serveInstallation`
runs the invite/admit/waitlist/suspend/uninstall lifecycle through the tenant
store and registry, and the GitHub delivery path decides tenant lookup and
suspension. Both are tested only by driving a full HTTP request through the
router (`relay/router.test.ts`, 601 lines, 25 cases), so a change to admission
or connection dispatch has to set up an envelope, a signature and a response
recorder to observe a state change.

The router also owns four bare `writeHead(204)` ack sites (`:2066`, `:2117`,
`:2148`, `:2204`) and its own reply shapes (`unavailable`, `accepted`, and the
inline `not found` / `unauthorized` / `body is not JSON` /
`installation names no account` answers). The shared reply and ack home
(`relay/reply.ts`, merged by `!396`) stops at the env handler's edge; without
this split the router remains a second place where a relay status and header
set are written by hand.

## Solution

`createRelayRouter` becomes wiring plus an ordered list of route-group
handlers, each a `RouteHandler` (`relay/routes/types.ts`, the console and
handler epic's `(req, res, url) => Promise<boolean>` shape), with new group
modules under `relay/routes/`, and each group answers through the same shared
reply and ack helpers in `relay/reply.ts`. Connection dispatch, the hosted App's deliveries
(including the installation lifecycle as a decision separate from its HTTP
answer), and the hosted boundary each have one readable home. Every request
still gets the same status, headers and body as today.

## Delivery shape

- Size: medium
- Shape: single-epic
- Rationale: one closure split into two reviewable route groups; `!396` and
  `!397` are merged and the shared reply/ack module is on main, and the epic
  plan picks the task boundary.

## User Stories

1. As a maintainer of a stored connection, I want its hook dispatch and its
   per-connection handler cache in one handler, so the 404, 503, 413, 401, 400
   and 204 answers are legible without reading hosted admission code.
2. As a maintainer of the hosted relay, I want an installation's admission,
   waitlist, suspension and removal decided in one place that can be tested
   without a signed HTTP request, so a tenant lifecycle change is not proved
   only through the router.
3. As whoever adds a hosted route or a connection kind, I want the router to be
   an ordered list of handlers with one last fall-through to the env tenant, so
   adding a group does not mean adding another branch to one 395-line closure.
4. As a reviewer, I want every router reply and its four 204 acks to go through
   the shared reply/ack helpers, so a missed ack is a missing helper call rather
   than a missing `writeHead`.

## Implementation Decisions

- **Target shape.** `createRelayRouter` keeps its exported name, arguments,
  options object and returned handler signature. Its body becomes environment
  and registry/store/secret wiring, then an ordered list of group handlers in
  today's order:
  1. hosted App delivery, only when hosted, for `POST /hooks/github/app`;
  2. hosted closed paths, only when hosted, for the exact path set the env
     tenant's hooks, dashboard, event log, re-drive and operator prefix;
  3. hosted account routes, only when hosted with a store, for `/api/hosted/*`;
  4. connection hooks for `/hooks/<forge>/<connection>` where the connection
     id matches today's pattern (at most one trailing slash);
  5. the env tenant's handler for every other path and method.

  Each group is a `RouteHandler` (`relay/routes/types.ts`) and returns whether
  it answered. New group modules live under `relay/routes/`. The env handler is
  the last entry and owns the fall-through.
- **Shared reply and ack home.** The router uses `relay/reply.ts` (merged by
  `!396`) as it is: `sendBody`, `sendJson`, `sendText`, `sendHtml` and
  `ackOnce`, not a second copy. The 404, 413 and 400 replies use `sendBody` and
  keep no Content-Type header; the 401, 503 and 202 replies use `sendText` and
  keep `text/plain`; the four 204 sites become `ackOnce` calls with no headers
  and no body. Each reply keeps exactly the body it sends today. The router
  adds no second reply helper.
- **Connection dispatch as one group.** The connection group owns the registry
  lookup for a connection id, the default-connection exclusion, the per-forge
  dispatch, the per-connection token provider cache, the five-minute handler
  cache with failed builds evicted for retry, the connection environment built
  through `connectionEnv`, and the `transcripts: null` / `issuePipelines:
  false` deps. It keeps GitLab's URL rewrite with its query string and GitHub's
  `POST`-only rule, bounded raw body read, HMAC check on the raw bytes before
  parsing or building a handler, repository-name validation and per-repository
  handler cache. A request whose body was already read reaches the connection's
  handler through the same replay helper as today.
- **Hosted App deliveries as one group, with the installation decision named.**
  The App group owns the method and configured-App and store checks, the raw
  body read, the signature check with the App's secret before parsing, JSON
  parse, and the non-installation path: account, tenant lookup and rename,
  invite-after-install admission, suspension, GitHub connection lookup, and
  delivery. The installation lifecycle (account validation, tenant id, uninstall
  removal and invite runtime clearing, waitlist on an uninvited install,
  suspension, admission with a one-use invite runtime and an unavailable offered
  runtime admitted without one) is one function returning what happened and
  what to answer, so it can be tested directly without a request. Registry
  invalidation and the log lines stay with the decision.
- **Hosted boundary as one group.** The closed-path set stays exactly the seven
  path forms it closes today; `/api/hosted/*` delegation to the existing hosted
  account routes keeps its `hosted && store` condition, its injected console
  session, its invalidation callback and its origin settings. A request the
  account routes do not claim still falls through.
- **Order and auth are behaviour.** Hosted mode closes the env tenant's hooks
  and cross-tenant routes before the connection match; the App route is
  matched before the closed set; account routes are claimed only on
  `/api/hosted/`; a non-hosted `/api/hosted/*` request still reaches the env
  handler; `/health` still answers from the env handler in both modes. GitLab
  authentication stays in the connection's handler, not in the router; GitHub
  checks its signature on the raw body before parsing and before minting
  anything, and fails closed when the webhook secret is unset. Body limits
  stay at the webhook maximum; `413` keeps its error text with no Content-Type
  header, `401` its `text/plain` body, `400` its `body is not JSON` or
  `installation names no account` body with no Content-Type header, `404` its
  `not found` body with no Content-Type header, `503` its `connection
  unavailable` body with `text/plain`, and `202` its `text/plain` reason body.
  The 204s carry no headers and no body.
- **No new state or crossing.** No new environment variable, option, route,
  status or header; no change to who may call what; the hosted account routes
  module keeps its own policy and wiring; the env handler, dispatch and
  scheduler are untouched. Connection handler builds still receive the same
  injected builder in tests, and the router's existing dependencies object
  remains the one seam tests use.
- **The tenancy decisions keep their current answers.** A login that fits no
  tenant id is refused or ignored as today; a tenant still keyed by its login
  is still found by nothing here; an invite's runtime is used once by the
  admission that creates the tenant and cleared on uninstall even when unused;
  an invited-but-unadmitted install is admitted on its next delivery; a renamed
  account keeps its tenant; an account with no tenant, or a suspended tenant,
  is answered 202 and wakes nothing.

## Testing Decisions

- Every one of the 25 existing router cases moves beside its group with its
  assertions intact (connection hooks, GitHub per-repository dispatch, bad
  signature, no-repository ack, hosted App install/admit/waitlist/uninstall/
  suspend/rename/runtime/202 answers, closed paths, account-route delegation).
  No existing assertion about a status, header or body is weakened or deleted.
- The installation lifecycle gains direct tests at its decision seam: invited
  install, uninvited waitlist, invite runtime used once and cleared on
  uninstall, unavailable offered runtime, suspend, uninstall removing tenant
  and clearing an unused invite runtime. These stand beside the request-level
  cases rather than replacing them.
- The ordered router has tests for its order: hosted App before the closed set,
  closed set before connection match, connection match before the env handler,
  account routes only when hosted with a store, and `/health` reaching the env
  handler in both modes.
- One test proves the router's four acks are emitted through `ackOnce` (each
  site still answers 204 once, with no headers and no body).
- The router's reply headers are pinned: the response fakes in
  `relay/router.test.ts` must capture the headers passed to `writeHead`, not
  only the status, and the tests hold 404, 413 and 400 to no Content-Type
  header, 401, 503 and 202 to `text/plain`, and every 204 to no headers and no
  body.
- Proof for the work: `npm run check:types`, `npm run lint`, `npm test` and
  `tests/workflow.integration.ts` on the default-branch pipeline. The MRs report
  `wc -l relay/server.ts` (2,368 today), `createRelayRouter`'s length (395
  today, `relay/server.ts:1882`–`:2276`) and `relay/router.test.ts` (601 lines /
  25 cases today), plus that `relay/dockerfile.test.ts` copies every module the
  relay reaches.

## Out of Scope

- `createRelayHandler` and its route groups, the webhook transaction and
  `relay/reply.ts` itself: the `relay-handler-seams` epic (`!320`, `!396` and
  `!397` merged) owns those.
- The hosted account route bodies and policy (`relay/console/hosted-admin.ts`),
  the console's own routes, the hosted tenant store's schema or invariants.
- Any route, method, status code, header or body change; any new endpoint; any
  change to who may call what.
- Dispatch (`relay/dispatch.ts`), the scheduler, the observability ring and the
  dashboard renderer.
