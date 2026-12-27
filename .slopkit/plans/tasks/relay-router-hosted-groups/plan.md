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
**Spec:** `.slopkit/specs/relay-router-seams/SPEC.md`.

## Problem and evidence

After task 1 the router's ordered list has one hosted entry carrying everything hosted mode does. Inside it, `serveApp` (`relay/server.ts:2152`–`:2241`), `serveInstallation` (`:2087`–`:2150`) and the returned function's hosted branch (`:2243`–`:2250`) hold three separate authorities: the GitHub App's deliveries, the closed-path set (`hostedClosed`, `:2292`) and `/api/hosted/*` delegation. Adding a hosted route still means editing that branch.

The installation lifecycle decides admission, waitlist, suspension and uninstall through the tenant store and the registry, but the only way to observe a decision is a signed delivery through the whole router: `relay/router.test.ts` (601 lines, 25 cases) builds an envelope, a signature and a response recorder to see a tenant appear or vanish. The hosted replies also still spell out their own statuses and headers (`accepted` at `:2079`, the 400 `installation names no account` and three bare `writeHead(204)` acks at `:2117`, `:2148`, `:2204`), and the test fakes record only the status, so no test pins those headers.

## In scope

- The hosted entry splits into three `RouteHandler` groups (`relay/routes/types.ts`) under `relay/routes/`, registered only when hosted, in today's order: the GitHub App delivery for `POST /hooks/github/app`; the closed-path set; and `/api/hosted/*` account routes, the last only when hosted with a store.
- The App group owns the method check, the configured-App and store checks, the bounded raw body read, the signature check with the App's secret on the raw bytes before parsing, the JSON parse, and the non-installation path: account, tenant lookup and rename, invite-after-install admission, suspension, GitHub connection lookup and delivery.
- The installation lifecycle becomes one named decision that returns what happened and what to answer, callable without an HTTP request. It keeps account validation, the tenant id, uninstall removal with waitlist clearing and invite runtime clearing, the waitlist on an uninvited install, suspension, admission with a one-use invite runtime, the admission without one of an offered runtime the relay does not serve, and every store write, registry invalidation and log line it has today.
- The closed-path group keeps the seven closed path forms exactly as they are. The account-route group keeps the hosted-with-store condition, the injected console session, the invalidation callback and the origin settings, and returns false for a request those routes do not claim so it falls through.
- Hosted replies go through `relay/reply.ts` as it is: `sendBody` for 404, 413 and 400 (no `Content-Type` header), `sendText` for 401, 503 and 202 (`text/plain`), and `ackOnce` for the remaining 204 acks. Bodies stay exact: `not found`, the read error text, `body is not JSON`, `installation names no account`, `unauthorized`, `connection unavailable`, and the 202 reason.
- The hosted router cases move beside their groups with assertions intact, the router test response fakes capture the headers passed to `writeHead` and the hosted assertions pin them, the installation decision gains direct tests, and the router gains order and hosting-gate tests: App before the closed set, the closed set before the connection match, the connection match before the env handler, account routes only when hosted with a store, and `/health` in both modes.
- `createRelayRouter`'s body is wiring and the ordered list; no route branch remains outside a group.

## Out of scope

- The connection group and the introduction of the ordered list, reply adoption and header-recording fakes for the connection path and the router shell. Task 1 owns those.
- The hosted account route bodies and policy, the console's own routes, and the tenant store's schema or invariants.
- Any change to a route, method, status code, header or body; any new endpoint; any change to who may call what.
- `createRelayHandler` and its groups, `relay/reply.ts` itself, dispatch, the scheduler, the observability ring and the dashboard renderer.
- Any new environment variable or option on `createRelayRouter`.

## Risks and unknowns

- **The installation decision keeps every current answer and side effect.** A login that fits no tenant id is answered 202 `account cannot be a tenant`; a tenant still keyed by its login is found by nothing here; an uninvited install is waitlisted with no tenant; an invited-but-unadmitted install is admitted on its next delivery; an offered runtime is used once and cleared on uninstall even when unused; an offered runtime the relay does not serve admits without one; a suspended tenant and an account with no tenant answer 202 and wake nothing; uninstall removes the tenant and waitlist. Registry invalidation and the log lines stay with the decision, where a lost invalidation is invisible to the type check. Check: the direct decision cases for each path, the moved request-level cases, and that each branch still invalidates the registry.
- **Auth runs on raw bytes before parsing.** The App secret is checked over the raw body before JSON parse and before any handler is built; an unreadable secret answers 503 `connection unavailable` with `text/plain`, and an unset or wrong secret answers 401 `unauthorized` with `text/plain`. Check: the moved bad-signature case and a case with an unset secret.
- **Order and hosting gate are behaviour.** The App route is matched before the closed set; the closed set before the connection match; account routes are claimed only on `/api/hosted/` when hosted with a store, and an unclaimed request falls through; a non-hosted `/api/hosted/*` request reaches the env handler; `/health` answers from the env handler in both modes. Check: new order and hosting-gate tests for each of those.
- **Headers and bodies are behaviour.** The 404, 413 and 400 replies carry no `Content-Type` header; 401, 503 and 202 carry `text/plain`; every 204 carries no headers and no body. A helper that added the console's `no-store` / `nosniff` pair, or a reply switched to `sendText`, would change these. Check: header-pinning assertions on each hosted reply.
- **The options object is the test seam.** `registry`, `secrets`, `handlerFor`, `now`, `tokensFor`, `store` and `consoleSession` keep their meanings. Check: the installation decision and the groups take their dependencies from the options object, and the moved tests build the router with it alone.
- **Repository delivery is shared with the stored GitHub hook.** A split must not read the body twice for either caller or drop the replayed request that carries the rewritten URL. Check: a stored GitHub repository delivery and a hosted App repository delivery both reach the built handler with its body.
- **New group modules live under `relay/routes/`.** The image copies that directory whole; `relay/dockerfile.test.ts` must pass.
- **No assertion is weakened or deleted.** Each move compares the moved assertion set before and after. Check: the moved case count by describe and the total stay the same or grow.

## Dependencies

Task 1 (`relay-router-connection-group`) lands first: it introduces the ordered list and the connection group and leaves the hosted branch as one list entry for this task to split. Both tasks edit the same returned function in `relay/server.ts`, so they ship one at a time.

## Approach

Give each hosted boundary the `RouteHandler` shape and place the three groups in the list before the connection group, registering them only when hosted so a non-hosted relay never reaches them. Extract the installation lifecycle into a function that takes the store, App, event and payload it already reads and returns the outcome and the answer; the App group turns that answer into the HTTP reply. Keep the hosting condition at wiring time rather than inside a group's path match. Rejected: leaving the closed set and account delegation as a branch before the list, which would leave the router with a route branch outside it. Rejected: testing the decision only through the group handler, which keeps the signature and envelope setup the decision is meant to drop.

## Acceptance criteria

- Given a hosted relay and a signed GitHub App delivery, the signature is checked on the raw bytes before parsing or building a handler; a bad or unset secret answers 401 `unauthorized` with `text/plain` and wakes nothing, and an unreadable secret answers 503 `connection unavailable` with `text/plain`. An unconfigured App or a hosted relay with no store answers 503 the same way; a non-POST request to the App path answers 404 `not found` with no `Content-Type` header.
- Given an installation event, the decision function called directly admits an invited install (the tenant appears, with the offered runtime when one is offered), waitlists an uninvited install with no tenant, admits an invited-but-unadmitted install on its next delivery, uses an invite's offered runtime once and clears it, admits without a runtime when the offered runtime is not served, suspends on suspend, removes the tenant and waitlist on uninstall and clears any unused invite runtime, and answers 202 while waking nothing for a suspended tenant or an account with no tenant. Each path keeps its registry invalidation and log line.
- Given the same deliveries through the router, the answers match today: 204 with no headers and no body on uninstall, admission and suspend; 202 with `text/plain` and today's reason on an ignored login, a waitlist, a suspended tenant, a missing tenant and a missing GitHub connection; 400 with no `Content-Type` header for `body is not JSON` and `installation names no account`; `not found` for a renamed account's old login finding nobody.
- Given hosted mode, a request naming one of the seven closed paths answers 404 `not found` with no `Content-Type` header; `/api/hosted/*` is claimed only when hosted with a store and an unclaimed request falls through; a non-hosted `/api/hosted/*` request reaches the env handler; `/health` answers from the env handler in both modes.
- Given the ordered list, the App route is matched before the closed set, the closed set before the connection match, and the connection match before the env handler.
- `createRelayRouter`'s body is wiring and an ordered list of `RouteHandler` groups with the env handler last, and no route branch remains outside a group. No hosted reply spells out its status and content type inline: 404, 413 and 400 go through `sendBody`, 401, 503 and 202 through `sendText`, and the 204 acks through `ackOnce`.
- The router's response fakes record the headers passed to `writeHead`, and the hosted assertions pin each reply's headers.
- All 25 original router cases stand with their assertions intact, and the moved case count by describe stays the same or grows.
- `relay/dockerfile.test.ts` passes.

## Proof

- Before and after in the MR: `wc -l relay/server.ts`, `createRelayRouter`'s length, `relay/router.test.ts`'s lines and case count, and the count of bare `writeHead(204)` sites and hand-built replies in the router (at task 1's end, the hosted 202 `accepted`, the 400 `installation names no account` and the three hosted 204 acks remain).
- The MR names the moved router cases by describe and the new tests: the direct installation-decision cases (invited install, uninvited waitlist, runtime used once and cleared on uninstall, unavailable offered runtime, suspend, uninstall removing the tenant and clearing an unused invite runtime), the hosted reply-header assertions, and the order and hosting-gate cases.
- `relay/dockerfile.test.ts` result.
- `npm run check:types`, `npm run lint`, `npm test`, and `tests/workflow.integration.ts` on the default-branch pipeline.

## Open decisions

None.
