---
title: Hosted App deliveries and the hosted boundary are route groups, with the installation decision named
status: "status::draft"
kind: task
parent: relay-router-seams
spec: relay-router-seams
source_mr_iid: 404
split_from_mr_iid: 404
mr_iid: 411
---
# Hosted App deliveries and the hosted boundary are route groups, with the installation decision named

**Outcome:** `createRelayRouter`'s ordered list holds a hosted App delivery group, a hosted closed-path group and a hosted account-route group in today's order; hosted replies go through `relay/reply.ts`; the installation lifecycle is one function returning what happened and what to answer that is called directly without an HTTP request.
**Epic:** [The outer relay router gets one handler per route group](../../epics/relay-router-seams/plan.md), task 2 of 2. Read the epic first for route ordering, reply-shape and hosting-gate risks.
**Spec:** [relay-router-seams SPEC](../../../specs/relay-router-seams/SPEC.md).

## Problem and evidence

On main today, before task 1 lands, the router's hosted branch is one block inside the closure returned by `createRelayRouter`. `serveApp` (`relay/server.ts`:2152-2241), `serveInstallation` (`:2087-2150`) and the hosted branch of the returned function (`:2243-2250`) hold three separate authorities: the GitHub App's deliveries, the closed-path set (`hostedClosed`, `:2292`) and `/api/hosted/*` delegation. Adding a hosted route still means editing that branch. After task 1 these three live inside a single hosted entry in the ordered list; this task splits that entry.

The installation lifecycle decides admission, waitlist, suspension and uninstall through the tenant store and the registry, but the only way to observe a decision is a signed delivery through the whole router. `serveInstallation` takes `res` and writes the answer itself, so nothing can call it without an HTTP response. `relay/router.test.ts` (601 lines, 25 cases, 17 of them hosted) builds an envelope, a signature and a response recorder to see a tenant appear or vanish.

The hosted replies also still spell out their own statuses and headers (`accepted` at `:2079`, the 400 `installation names no account` and three bare `writeHead(204)` acks at `:2117`, `:2148`, `:2204`). The test fakes `call` and `send` in `relay/router.test.ts` ignore the second argument to `writeHead`, so no test pins those headers, and a helper that starts adding one would pass unnoticed.

## In scope

- The hosted entry left by task 1 splits into three `RouteHandler` groups (`relay/routes/types.ts`) under `relay/routes/`, registered only when hosted, in today's order before the connection group and the env handler: the GitHub App delivery for `POST /hooks/github/app`; the seven closed-path forms; and `/api/hosted/*` account routes, the last only when hosted with a store.
- The App group owns the method check, the configured-App and store checks, the bounded raw body read, the secret read and signature check on the raw bytes before parsing, the JSON parse, and the non-installation path: account, tenant lookup and rename, invite-after-install admission, suspension, GitHub connection lookup and delivery. It maps the installation decision's answer to the shared reply helpers, and keeps today's catch that turns a thrown store or registry error into the logged 503.
- The installation lifecycle becomes one named function that can be imported and called without an HTTP request. It takes the tenant store, the hosted App, the registry, the environment, the event name and the payload as arguments and never touches a response object. It returns an outcome that distinguishes admitted, waitlisted, suspended, uninstalled, ignored login and missing account, together with the status and body the router answers. It keeps account validation, the tenant id, uninstall removal with waitlist clearing and invite runtime clearing, the waitlist on an uninvited install, suspension and unsuspend, admission with a one-use invite runtime, the admission without one of an offered runtime the relay does not serve, and every store write, registry invalidation and log line it has today. A store or registry failure propagates to the caller, as it does through the group today.
- The closed-path group keeps the seven closed path forms exactly as they are (the two env hooks, `/debug`, `/api/state`, `/api/events`, the re-drive path and the `/api/operator` prefix). The account-route group keeps the hosted-with-store condition, the injected console session, the invalidation callback and the origin settings, and returns false for a request those routes do not claim so it falls through.
- Hosted replies go through `relay/reply.ts` as it is: `sendBody` for 404, 413 and 400 (no `Content-Type` header), `sendText` for 401, 503 and 202 (`text/plain`), and `ackOnce` for the remaining hosted 204 acks. Bodies stay exact: `not found`, the read error text, `body is not JSON`, `installation names no account`, `unauthorized`, `connection unavailable`, and the 202 reasons.
- The 17 hosted router cases move beside their groups with assertions intact, the router test response fakes capture the headers passed to `writeHead` and the hosted assertions pin them, the installation decision gains direct tests, and the router gains order and hosting-gate tests: the App route before the connection match, closed paths answered without a registry lookup or handler build, account routes only when hosted with a store, and `/health` and unclaimed paths in both modes.
- `createRelayRouter`'s body is wiring and the ordered list; no hosted route branch remains outside a group.

## Out of scope

- The connection group and the introduction of the ordered list, reply adoption and header-recording fakes for the connection path and the router shell. Task 1 owns those.
- The hosted account route bodies and policy, the console's own routes, and the tenant store's schema or invariants.
- Any change to a route, method, status code, header or body; any new endpoint; any change to who may call what.
- `createRelayHandler` and its groups, `relay/reply.ts` itself, dispatch, the scheduler, the observability ring and the dashboard renderer.
- Any new environment variable or option on `createRelayRouter`.

## Risks and unknowns

- **The installation decision keeps every current answer and side effect.** A login that fits no tenant id is ignored with 202 `account cannot be a tenant`; a tenant still keyed by its login is found by nothing here; a delivery with no account answers 400 `installation names no account`; an uninvited install is waitlisted with no tenant; an invited-but-unadmitted install is admitted on its next delivery; an offered runtime is used once and cleared on admission and on uninstall even when unused; an offered runtime the relay does not serve admits without one; suspend marks the tenant suspended and unsuspend clears it; a tenant with no invite and no tenant row is waitlisted; uninstall removes the tenant and waitlist. Registry invalidation and the log lines stay with the decision, where a lost invalidation is invisible to the type check. Check: direct decision cases for each path, with a registry primed before the call so its cache proves the invalidation, the moved request-level cases, and the log lines.
- **A failed store or registry call has two shapes.** Inside the router an installation or non-installation failure is caught by the App group and answered 503 `connection unavailable` with `text/plain` after today's log line; called directly, the decision throws. Check: a store that rejects on the router path answers 503 with `text/plain`, and the direct call rejects.
- **Auth runs on raw bytes before parsing.** The App secret is checked over the raw body before JSON parse and before any handler is built; an unreadable secret answers 503 `connection unavailable` with `text/plain`, an unset or wrong secret answers 401 `unauthorized` with `text/plain`, bad JSON answers 400 `body is not JSON` with no `Content-Type` header, and an oversized body answers 413 with the read error text and no `Content-Type` header. Check: the moved bad-signature case, an unset-secret case, a bad-JSON case and an oversized-body case.
- **Order and hosting gate are behaviour where the paths overlap.** In hosted mode `/hooks/github/app` is claimed by the App group even if a stored connection has the id `app`, while `/hooks/github/app/` is not the App path and still falls to the connection lookup. A non-hosted `/hooks/github/app` also falls to the connection match today, so a stored connection with id `app` stays reachable there. Closed paths answer 404 without consulting the registry or building a handler. The closed group sits before the connection group in the wired list; no current connection path can be claimed by both, so the path outcome alone does not prove that pair's order. Account routes claim only `/api/hosted/` when hosted with a store and an unclaimed request falls through; a non-hosted `/api/hosted/*` request reaches the env handler; `/health` answers from the env handler in both modes. Check: new order and hosting-gate tests for each observable point.
- **Headers and bodies are behaviour.** The 404, 413 and 400 replies carry no `Content-Type` header; 401, 503 and 202 carry `text/plain`; every 204 carries no headers and no body. The decision returns a status and body without any content type, and the group picks `sendBody`, `sendText` or `ackOnce` by status, so neither layer can add a header the other did not intend. A helper that added the console's `no-store` / `nosniff` pair, or a reply switched to `sendText`, would change these. Check: header-pinning assertions on each hosted reply.
- **The options object is the test seam.** `registry`, `secrets`, `handlerFor`, `now`, `tokensFor`, `store` and `consoleSession` keep their meanings. The direct decision takes its store, registry, App, environment, event and payload as arguments instead of reading module state or `process.env`, so a test can pass the offered runtimes in the environment object. Check: the direct decision tests and the moved router tests build everything from explicit arguments and the options object.
- **Repository delivery is shared with the stored GitHub hook.** A split must not read the body twice for either caller or drop the replayed request that carries the rewritten URL. Check: a stored GitHub repository delivery and a hosted App repository delivery both reach the built handler with its body.
- **New group modules live under `relay/routes/`.** The image copies that directory whole; `relay/dockerfile.test.ts` follows the server's imports and must pass.
- **No assertion is weakened or deleted.** Each move compares the moved assertion set before and after. Check: the 17 hosted cases and the not-hosted `/api/hosted/*` case keep their count by describe and their assertions, and the total only grows.

## Dependencies

Task 1 (`relay-router-connection-group`, !410) lands first: it introduces the ordered list and the connection group and leaves the hosted branch as one list entry for this task to split. Both tasks edit the same returned function in `relay/server.ts`, so they ship one at a time.

## Approach

Give each hosted boundary the `RouteHandler` shape and place the three groups in the list before the connection group, adding them at wiring time only when hosted so a non-hosted relay never builds or reaches them. Keep the hosting condition at wiring time rather than inside a group's path match.

The App group stays the one place that reads the request: method, App configuration and store, bounded body, secret, signature over the raw bytes, parse, then event dispatch. Installation events call the extracted decision and translate its status and body into the shared helper for that status; other events continue through the account, tenant and connection path and the existing catch. The decision is exported from the App group's module with its dependencies passed in, so direct tests need no request, no signature and no response recorder. Rejected: keeping it as a closure that takes `res`, which cannot be called without an HTTP response. Rejected: returning a response-shaped object with headers from the decision, which would move reply-header choices out of the groups that own them.

The account-route group wraps the already-built hosted admin only when hosted with a store and returns false when the admin does not claim the request. The closed-path group keeps the existing path predicate and answers through `sendBody`. Rejected: leaving the closed set and account delegation as branches before the list, which would leave the router with a route branch outside it.

## Acceptance criteria

- Given a hosted relay, a request to `POST /hooks/github/app` is answered by the App group: a non-POST request answers 404 `not found` with no `Content-Type` header; an unconfigured App or a hosted relay with no store answers 503 `connection unavailable` with `text/plain`; an unreadable secret answers 503 the same way; an unset or wrong signature answers 401 `unauthorized` with `text/plain` without parsing the body or building a handler; a signed delivery with bad JSON answers 400 `body is not JSON` with no `Content-Type` header; an oversized body answers 413 with the read error text and no `Content-Type` header.
- Given an installation event, the decision called directly with a store, App, registry, environment, event and payload returns an outcome and an answer without a response object: an invited install admits the tenant (with the offered runtime when one is offered), an uninvited install is waitlisted with no tenant, an invited-but-unadmitted install is admitted on its next delivery, an invite's offered runtime is used once and cleared on admission, an uninstall removes the tenant and waitlist and clears an unused invite runtime, an offered runtime the relay does not serve admits without one, suspend marks the tenant suspended and unsuspend clears it, a login that fits no tenant id returns the ignored outcome with 202 `account cannot be a tenant`, and a payload with no account returns 400 `installation names no account`. Each mutating path invalidates the registry cache and logs, so a primed registry shows the change on its next read. A rejecting store propagates out of the call.
- Given the same installation events through the router, the answers match today: 204 with no headers and no body on uninstall, admission and suspend; 202 with `text/plain` and today's reason for an ignored login and a waitlist; 400 with no `Content-Type` header for `installation names no account`; and a store failure answers 503 `connection unavailable` with `text/plain`.
- Given a non-installation App delivery through the router, a renamed account keeps its tenant under the same id with the new name; an account invited after installing is admitted and delivered; an account with no tenant, a suspended tenant and a tenant with no GitHub connection answer 202 with `text/plain` and today's reasons and wake nothing; a second account registering a renamed account's old login is waitlisted and answers 202 `no tenant` on its delivery, waking nothing.
- Given hosted mode, a request naming one of the seven closed path forms answers 404 `not found` with no `Content-Type` header without a registry lookup or handler build; `/api/hosted/*` is claimed only when hosted with a store and an unclaimed request falls through; a non-hosted `/api/hosted/*` request reaches the env handler; `/health` answers from the env handler in both modes; in hosted mode `/hooks/github/app` is claimed by the App group even when a stored connection has the id `app`, while `/hooks/github/app/` falls to the connection lookup.
- Given the ordered list, the three hosted groups sit before the connection group and the env handler is last; no hosted route branch remains outside a group.
- No hosted reply spells out its status and content type inline: 404, 413 and 400 go through `sendBody`, 401, 503 and 202 through `sendText`, and the hosted 204 acks through `ackOnce`.
- The router's response fakes record the headers passed to `writeHead`, and the hosted assertions pin each reply's headers and empty 204 bodies.
- All 17 hosted router cases and the not-hosted `/api/hosted/*` case stand with their assertions intact, and the moved case count by describe stays the same or grows.
- `relay/dockerfile.test.ts` passes.

## Proof

- Before and after in the MR: `wc -l relay/server.ts`, `createRelayRouter`'s length, `relay/router.test.ts`'s lines and case count, and the count of bare `writeHead(204)` sites and hand-built replies in the router. At task 1's end, the hosted 202 `accepted`, the 400 `installation names no account` and the three hosted 204 acks remain; after this task the hosted count is zero.
- The MR names the moved hosted router cases by describe and the new tests: the direct installation-decision cases (invited install, uninvited waitlist, invited-after-install admission, runtime used once and cleared on admission and on uninstall when unused, unavailable offered runtime, suspend and unsuspend, ignored login, missing account, rejecting store, registry invalidation), the hosted reply-header assertions, and the order and hosting-gate cases (App path with a connection id `app`, trailing slash fallthrough, closed paths without lookup, account routes with and without a store, `/health` in both modes).
- A primed registry shows the cache cleared by each mutating decision path, compared against the same read without a call.
- `npm test` passes, including `relay/router.test.ts`, the hosted group tests and `relay/dockerfile.test.ts`.
- `npm run check:types`, `npm run lint`, and `npm run test:integration` on the default-branch pipeline.

## Open decisions

None.
