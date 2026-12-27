---
title: Stored connection hooks answer from one group handler and the router reads as an ordered list
status: "status::draft"
kind: task
parent: relay-router-seams
spec: relay-router-seams
source_mr_iid: 404
split_from_mr_iid: 404
mr_iid: 410
---
# Stored connection hooks answer from one group handler and the router reads as an ordered list

**Outcome:** `createRelayRouter` wires its dependencies and returns an ordered list of `RouteHandler` groups ending with the env handler; stored GitLab and GitHub connection hooks are served by one group handler that owns lookup, exclusion, caches, env building and body replay, and every reply it sends goes through `relay/reply.ts`.
**Epic:** [The outer relay router gets one handler per route group](../../epics/relay-router-seams/plan.md), task 1 of 2. Read the epic first for route ordering, reply-shape and hosting-gate risks.
**Spec:** `.slopkit/specs/relay-router-seams/SPEC.md`.

## Problem and evidence

`createRelayRouter` (`relay/server.ts:1882`–`:2276`, 395 lines in a 2,368-line file) holds four jobs in one closure. The stored connection path alone carries registry lookup, default-connection exclusion, per-forge dispatch, the token-provider and five-minute handler caches, connection env building, URL rewrite and body replay, and its failure answers. None of that is legible without reading the hosted admission branches beside it, and the returned function opens with hosted branches before it even looks at a connection hook.

The replies have no shared home either. `relay/reply.ts` merged in `!396` with `sendBody`, `sendText`, `sendJson`, `sendHtml` and `ackOnce`, yet the router spells out status and headers at each site (`res.writeHead(503, { "Content-Type": "text/plain" })` and its siblings in `:1997`–`:2270`) and writes four bare `writeHead(204)` acks (`:2066`, `:2117`, `:2148`, `:2204`). `relay/router.test.ts` (601 lines, 25 cases) drives everything through a full HTTP request, and its response fakes in `call` and `send` record only the status, so no router test pins a reply's headers today.

Two things in the code shape the move beyond extracting a closure:

- The handler-building path is already shared. The hosted App's non-installation delivery calls the same `deliver` (`:2052`), `handlerFor` (`:1962`), `tokensFor` (`:1939`), `unavailable` (`:1995`) and `replayedRequest` (`:2303`) as a stored GitHub connection. Taking them private to the connection group strands the hosted entry that task 1 leaves in place.
- The connection match is mode-independent today. In a non-hosted relay `POST /hooks/github/app` matches `/hooks/(gitlab|github)/<id>` with id `app`, finds no such connection and answers 404 `not found` (`:2258`–`:2272`). Only the hosted entry, which runs before the match, turns that path into an App delivery.

## In scope

- `createRelayRouter` keeps its exported name, arguments, options object and returned `(req, res) => Promise<void>` handler. Its body becomes wiring plus an ordered `RouteHandler` list shaped like `createRelayHandler`'s own list (`relay/server.ts:980`–`:1011`), ending with the env handler, which claims everything left. Hosted mode stays as one entry in that list with its current inline behaviour.
- Stored connection hooks for GitLab and GitHub become one `RouteHandler` under `relay/routes/`, constructed from a deps object like the sibling groups (`createEventsHandler`, `createHealthHandler`), so it can be built and tested without `createRelayRouter` and without hosted code. It owns registry lookup, default-connection exclusion, per-forge dispatch, both caches, connection env built through `connectionEnv`, URL rewrite with its query string, GitHub's `POST`-only rule, the bounded body read, the signature check on the raw bytes, repository-name validation and body replay.
- The connection match keeps today's pattern in both modes. With hosted mode off, `/hooks/github/app` still reaches the connection group and answers 404 `not found`; it falls through to the env handler only if the match changed.
- Cache behaviour stays: one token provider per connection identity, a five-minute handler cache keyed by connection and repository, a pending build shared by concurrent requests, and a failed build evicted so the next request retries.
- Every reply the connection path and the router shell send goes through `relay/reply.ts` as it is: `sendBody` for the 404, 413 and 400 answers (no `Content-Type` header), `sendText` for 401, 503 and 202 (`text/plain`), and `ackOnce` for the 204 site it reaches. No second reply helper is added, and each body stays exact. `unavailable` and `accepted` are shared with the hosted entry this task leaves inline, so converting them also moves the hosted 503 and 202 onto `sendText`, with the same status and body.
- The router test response fakes capture the headers passed to `writeHead` (both the `call` and `send` recorders in `relay/router.test.ts`), and assertions pin each moved reply's headers: 404, 413 and 400 carry no `Content-Type`; 401, 503 and 202 carry `text/plain`; 204 carries no headers and no body.
- The connection group's cases move beside it and construct the group directly, proving it needs neither the router nor hosted code. The router shell's cases stay with the shell and cover the list order: the hosted entry before the connection match, the connection match before the env handler, and an unmatched path falling through to the env handler.
- `relay/dockerfile.test.ts` passes: every module the server reaches, including the new group module, is copied into the image.

## Out of scope

- Splitting the hosted branch into App delivery, closed-path and account-route groups, and naming the installation lifecycle decision. Task 2 owns those.
- Any change to a route, method, status code, header or body; any new endpoint; any change to who may call what.
- The hosted account route bodies and policy, the console's own routes, the tenant store, dispatch, the scheduler, the observability ring and the dashboard renderer.
- `relay/reply.ts` itself, and the env handler `createRelayHandler` with its route groups.
- Any new environment variable or option on `createRelayRouter`.

## Risks and unknowns

- **The handler-building seam has two callers in this task.** Stored GitHub connections and the hosted App's non-installation delivery both use the token providers, the handler cache, `connectionEnv`, the `transcripts: null` / `issuePipelines: false` deps, the raw body read and the replayed request. If the connection group keeps these private, the still-inline hosted entry either duplicates the cache and env builder or breaks. The plan leaves where it lives to the developer, but there must be one copy that both callers use. Check: the hosted "routes an issues delivery to its tenant's handler, signed body intact" case and the connection "sends a signed GitHub delivery to its repository's handler, body intact" case both stay green, and the handler-built-once assertion still sees a single build.
- **The group module must not import the router.** `replayedRequest` and `CONNECTION_HANDLER_TTL_MS` live in `relay/server.ts`; importing them back creates a module cycle that the type check and `relay/dockerfile.test.ts` (which walks forward `from` specifiers only) both pass silently. Check: the group module's runtime imports stay leaf-ward (reply, types, env builder, body reader), and its tests import it without loading `relay/server.ts`; the server starts under `npm test` and `relay/web.test.ts`.
- **The connection match must not consult hosted mode.** Excluding `/hooks/github/app` in the group would move a non-hosted 404 `not found` to the env handler. Check: a non-hosted `POST /hooks/github/app` case answers 404 `not found` with no `Content-Type` header, and a hosted App delivery still runs before the connection match.
- **Body replay must not read twice.** GitLab rewrites the request URL and hands the same request on; GitHub passes a replayed request carrying the raw bytes and the rewritten URL. A split that reads the body for the signature and forwards the spent request breaks both lanes. Check: the moved cases for a GitLab hook with a query string and a signed GitHub repository delivery reach the built handler with the body and URL intact.
- **Cache sharing is behaviour.** A shared pending build and a failure that is evicted is what lets a 503 retry succeed, and one token provider per connection identity is what reuses a GitHub App's minted tokens across its repository handlers. Check: the existing 503-then-retry case and the handler-built-once assertion stay green.
- **The options object is the only seam.** `registry`, `secrets`, `handlerFor`, `now`, `tokensFor`, `store` and `consoleSession` keep their meanings; a group that reads `env` directly instead of the injected seam passes the type check and breaks the test contract. Check: moved tests build the router through the options object with no real env, and the group's own deps carry the same injected registry, secrets, handler builder, clock and token providers.
- **Auth ordering differs by forge and is behaviour.** The GitHub hook path checks its signature on the raw bytes before parsing and before building a handler; GitLab's token check stays inside the connection's own handler. Check: the moved bad-signature case (401 `unauthorized`, `text/plain`), the GitHub `POST`-only rule and repository validation.
- **Order is behaviour.** With hosted mode still one inline entry, the list must match today's order: hosted entry, connection group, env handler. The hosted closed paths `/hooks/gitlab` and `/hooks/github` do not match the connection pattern, so only the order keeps them closed. Check: order tests send a hosted-closed path, a connection hook and an unmatched path in both modes.
- **No assertion is weakened or deleted.** Each move compares the moved assertion set before and after. Check: the moved case count by describe and the total stay the same or grow.

## Dependencies

None to land first: `relay/reply.ts` and `relay/routes/types.ts` are on main from `!396` and `!397`. Task 2 is blocked by this one: it splits the hosted entry this task leaves in place, and both tasks edit the same returned function, so they ship one at a time.

## Approach

Introduce the ordered list first and move the stored connection hooks into a group module under `relay/routes/`, leaving the hosted branch as the leading list entry with its current inline code. Keep the handler-building seam (token providers, cache, env build, deps, body read, replay) in one place that both the connection group and the hosted entry call until task 2 moves the hosted caller, so task 1 neither duplicates it nor changes the hosted delivery's behaviour. Wire the connection group and the router shell through `relay/reply.ts`, and keep the router's options object as the only seam.

Rejected: splitting hosted and connections in one pass, which mixes two reviewable boundaries and their test moves in one diff. Rejected: a local reply helper in the router rather than calling the shared module. Rejected: building the connection group inside the router only, which would leave its cases in `relay/router.test.ts` and keep hosted code on their path.

## Acceptance criteria

- Given a stored GitLab or GitHub connection, when its hook URL is posted to, the response has today's status, headers and body: an unknown id, a GitHub id on the GitLab route, the default connection and a non-POST GitHub request answer 404 `not found` with no `Content-Type` header; an unreadable secret answers 503 `connection unavailable` with `text/plain` and the next request retries; an oversized body answers 413 with no `Content-Type` header; a bad GitHub signature answers 401 `unauthorized` with `text/plain`; a bad GitHub payload answers 400 `body is not JSON` with no `Content-Type` header; a GitHub delivery naming no repository answers 204 with no headers and no body.
- Given a relay with hosted mode off, when `POST /hooks/github/app` arrives, the connection group answers 404 `not found` with no `Content-Type` header rather than falling through to the env handler.
- Given a hosted relay, when a signed delivery for a tenant's GitHub connection arrives at `/hooks/github/app`, the tenant's handler is built once per repository through the same handler-building seam a stored connection uses, with the body and rewritten URL intact.
- Given a GitLab hook with a query string, the connection's handler receives the rewritten URL with that query string; given a GitHub App delivery for a repository, the handler is built once per repository with the same connection env.
- Given concurrent requests for one connection, they share one pending build; given a build that fails on the way to a secret, the failure is evicted and the next request rebuilds and succeeds.
- `createRelayRouter` keeps its exported name, arguments, options object and returned handler signature. Its body is wiring and an ordered list of `RouteHandler` groups ending with the env handler, and no route branch for stored connections remains in the router function.
- The connection group is a `RouteHandler` built from its own deps object, and its tests construct it without `createRelayRouter` or hosted code; the group module has no runtime import back into the router module.
- No reply the connection path sends spells out its status and content type inline: 404, 413 and 400 go through `sendBody`, 401, 503 and 202 through `sendText`, and the 204 it reaches through `ackOnce`.
- The router's response fakes record the headers passed to `writeHead`, and the assertions hold 404, 413 and 400 to no `Content-Type` header, 401, 503 and 202 to `text/plain`, and 204 to no headers and no body.
- Given the ordered list, a hosted-only path is handled before the connection match, a connection hook before the env handler, and an unmatched path reaches the env handler.
- Every existing router assertion about a path, status, header or body stands, and the moved case count by describe stays the same or grows.
- `relay/dockerfile.test.ts` passes.

## Proof

- Before and after in the MR: `wc -l relay/server.ts` (2,368 today), `createRelayRouter`'s length (395 today, `relay/server.ts:1882`–`:2276`), `relay/router.test.ts` (601 lines / 25 cases today), and the count of bare `writeHead(204)` sites and hand-built replies in the router (four acks at `:2066`, `:2117`, `:2148`, `:2204` today).
- The MR names the moved router cases by describe and the new tests: reply-header assertions for 404, 413, 400, 401, 503, 202 and 204; the non-hosted `/hooks/github/app` case; the order cases for both modes; and the connection group's own test file beside the module.
- The hosted delivery case and the connection GitHub delivery case show the shared seam builds each handler once and passes body and URL intact.
- `relay/dockerfile.test.ts` result.
- `npm run check:types`, `npm run lint`, `npm test`, and `tests/workflow.integration.ts` on the default-branch pipeline.

## Open decisions

None.
