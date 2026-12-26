---
title: The outer relay router gets one handler per route group
status: "status::ready"
kind: epic
spec: relay-router-seams
source_mr_iid: 404
split_from_mr_iid: 404
mr_iid: 404
---
# The outer relay router gets one handler per route group

**Outcome:** `createRelayRouter` wires its dependencies and returns an ordered list of route-group handlers: the hosted App's deliveries, the hosted boundary and account routes, the stored connection hooks, and the env tenant's handler last. The installation lifecycle is a named decision that returns what happened and what to answer, so it is tested without a signed HTTP request. Every router reply and its four 204 acks go through the shared reply/ack module the handler epic introduces, and every existing request gets the same status, headers and body as today.

**Spec:** `.slopkit/specs/relay-router-seams/SPEC.md`.

**Delivery shape:** medium · single epic, two tasks · one closure split into two reviewable route groups once the handler epic's shared reply/ack module has landed; the connection group and the hosted groups edit the same returned function, so they ship one at a time.

## Problem and evidence

`createRelayRouter` runs `relay/server.ts:2309`–`:2702` (394 lines) and `relay/router.test.ts` is 601 lines with 25 cases. The closure does four jobs: stored connection hooks (registry lookup, per-connection handler and token-provider caches, per-forge dispatch, env building, the 404, 503, 413, 401, 400 and 204 answers), the hosted App's deliveries with the tenancy lifecycle, the hosted boundary with `/api/hosted/*` delegation, and fall-through to `createRelayHandler`.

Two things make that a problem beyond length. `serveInstallation` decides admission, waitlist, suspension and uninstall through the tenant store and registry, but the only way to observe a decision is a signed GitHub delivery through the whole router; the 25 cases set up an envelope, a signature and a response recorder to see a tenant appear or vanish. And the router still writes four bare `writeHead(204)` acks plus its own plain-text replies (`unavailable`, `accepted`, inline `not found`, `unauthorized`, `body is not JSON`, `installation names no account`), while the shared reply/ack home (`!396`) is introduced for the env handler only. The `relay-handler-seams` epic (`!320`) deferred this layer to a later spec on purpose.

## What the epic delivers

- `createRelayRouter` keeps its exported name, arguments, options object and returned handler signature. Its body is environment and registry/store/secret wiring, then an ordered list of group handlers in today's order:
  1. hosted App delivery, only when hosted, for `POST /hooks/github/app`;
  2. hosted closed paths, only when hosted, for the seven path forms it closes today (the env hooks, `/debug`, `/api/state`, `/api/events`, the re-drive path and the operator prefix);
  3. hosted account routes, only when hosted with a store, for `/api/hosted/*`;
  4. connection hooks for `/hooks/<forge>/<connection>`;
  5. the env tenant's handler, last, which owns the fall-through.

  Each group has the shape `(req, res, url) => Promise<boolean>` and returns whether it answered.
- A connection group owns the stored connection's whole request: registry lookup, default-connection exclusion, per-forge dispatch, the per-connection token provider cache, the five-minute handler cache with failed builds evicted for retry, the connection env built through `connectionEnv`, and the `transcripts: null` / `issuePipelines: false` deps. It keeps GitLab's URL rewrite with its query string, GitHub's `POST`-only rule, the bounded raw body read, the HMAC check on the raw bytes before parsing or building a handler, repository-name validation and the per-repository handler cache. A body already read reaches the connection's handler through the same replay as today.
- The hosted App's deliveries are one group with the installation lifecycle as a named decision. The group owns the method, configured-App and store checks, raw body read, signature check with the App's secret before parsing, JSON parse, and the non-installation path (account, tenant lookup and rename, invite-after-install admission, suspension, GitHub connection lookup, delivery). The installation lifecycle is one function returning what happened and what to answer, keeping its store writes, registry invalidation and log lines, and it can be called directly.
- The hosted boundary is one group: the closed-path set stays exactly as it is, and `/api/hosted/*` delegation keeps its hosted-with-store condition, injected console session, invalidation callback and origin settings. A request the account routes do not claim still falls through.
- Every router reply and its four 204 acks go through the shared module from `!396` (`sendJson`, `sendText`, `sendHtml`, `ackOnce`). Plain-text answers keep the headers and bodies they send today; the console's `no-store` / `nosniff` pair is passed by a caller that wants it, not added by the helper.
- The 25 existing router cases move beside their group with their assertions intact. The installation decision gains direct tests, and the ordered router gains order tests.

## Out of scope

- `createRelayHandler` and its route groups, the webhook transaction and the reply/ack module itself: `relay-handler-seams` (`!320`, tasks `!396` and `!397`) owns those.
- The hosted account route bodies and policy (`relay/console/hosted-admin.ts`), the console's own routes, and the tenant store's schema or invariants.
- Any route, method, status code, header or body change; any new endpoint; any change to who may call what.
- Dispatch (`relay/dispatch.ts`), the scheduler, the observability ring and the dashboard renderer.
- Any new environment variable or option on `createRelayRouter`; the existing options object stays the test seam.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | Stored connection hooks answer from one group handler and the router reads as an ordered list | — (starts once `!396` is on main) | GitLab and GitHub connection hooks are served by one `(req, res, url) => Promise<boolean>` handler that owns lookup, default exclusion, both caches, env building, the raw-body signature check and repo validation; `createRelayRouter` returns wiring plus an ordered list ending with that group and the env handler; its 404, 503, 413, 401, 400 and 204 answers and the router's bare 204s go through the shared helpers; its tests move beside the group and the list order is tested |
| 2 | Hosted App deliveries and the hosted boundary are route groups, with the installation decision named | 1 | the hosted branch splits into the App delivery group, the closed-path group and the account-route group in today's order; the installation lifecycle is one decision function returning outcome and answer with direct tests; hosted replies and acks go through the shared helpers; order and hosting-gate tests cover App before closed set, closed set before connection match, account routes only hosted with a store, and `/health` in both modes |

Task boundaries: task 1 introduces the ordered list and the connection group, leaving the hosted branch as a single entry in that list with its current inline code. Task 2 splits that entry into the three hosted groups and makes the installation lifecycle callable on its own. Task 1 owns the shared-helper adoption for the connection group and the router shell; task 2 owns it for the hosted groups.

Why this order: the shared reply/ack module from `!396` is the contract both tasks adopt, so neither starts before it is on main. Task 1 is the walking skeleton for the router shape, and every request that reaches a stored connection or falls through is proved under the new list before the hosted groups move. Both tasks edit the same returned function in `relay/server.ts`, so they ship one at a time.

## Risks that shape the split

- **The shared module is an external contract.** Task 1 uses the module `!396` creates; it adds no second reply helper and copies nothing from an unmerged branch. If the module's helper set falls short of a router answer, the module grows there, not here.
- **Auth ordering differs by forge and is behaviour.** The GitHub App group checks the HMAC over the raw bytes before parsing and before building a handler, because a GitHub App mints tokens per repository; it fails closed when the webhook secret is unset. The GitLab token check stays inside the connection's own handler, not the router. The body read stays bounded at the webhook maximum and 413 keeps its error text.
- **Headers and bodies are behaviour.** 404 sends plain `not found`; 401 sends `text/plain` `unauthorized`; 413 sends the read error text; 400 sends plain `body is not JSON` or `installation names no account`; 503 sends `text/plain` `connection unavailable`; 202 sends `text/plain` with the reason; 204 writes no body. A helper that adds the console's headers would change all of these.
- **Order and hosting gate are behaviour.** The App route is matched before the closed set; the closed set before the connection match; account routes are claimed only on `/api/hosted/` when hosted with a store, and an unclaimed request falls through; a non-hosted `/api/hosted/*` request still reaches the env handler; `/health` reaches the env handler in both modes.
- **Cache behaviour is part of the connection contract.** One token provider per connection identity so a GitHub App's minted tokens are reused across its repository handlers. The handler cache is keyed by connection id (and repository for GitHub), lives five minutes, shares a pending build across concurrent requests, and evicts a failed build so the next request retries; the 503-then-retry case in `relay/router.test.ts` pins that.
- **Body replay must not consume twice.** GitLab rewrites the request URL and hands the same request on; GitHub hands a replayed request carrying the raw body and the rewritten URL. A split that reads the body for the signature and then passes the spent request breaks both lanes.
- **The installation decision keeps every current answer.** A login that fits no tenant id is ignored with 202 `account cannot be a tenant`; a tenant still keyed by its login is found by nothing here; an uninvited install is waitlisted with no tenant; an invited-but-unadmitted install is admitted on its next delivery; an invite's offered runtime is used once by the admitting delivery and cleared on uninstall even when unused; an offered runtime the relay does not serve admits without one; a suspended tenant and an account with no tenant answer 202 and wake nothing; uninstall removes the tenant and waitlist. Registry invalidation and the log lines stay with the decision, so extracting it cannot drop an invalidation.
- **The options object is the test seam.** `registry`, `secrets`, `handlerFor`, `now`, `tokensFor`, `store` and `consoleSession` keep their meanings; an extraction that reads `env` directly breaks the seam without failing a type check.
- **The image copies relay modules by name.** `relay/dockerfile.test.ts` walks the server's local imports, so each task copies any new router module directory into the image in the same change, as a directory.
- **No assertion is weakened or deleted.** Each task compares the moved assertion set before and after; an assertion that must change is a declared behaviour delta.

## Acceptance criteria

- Given a stored GitLab or GitHub connection, when its hook URL is posted to, the connection group answers with today's status, headers and body: 404 plain `not found` for an unknown id, a GitHub id on the GitLab route, the default connection or a non-POST GitHub request; 503 `text/plain` `connection unavailable` when a secret cannot be read, and the next request retries; 413 for an oversized body; 401 `text/plain` `unauthorized` for a bad GitHub signature; 400 plain `body is not JSON` for a bad GitHub payload; 204 with no body for a GitHub delivery naming no repository; and one handler per repository for the GitHub App.
- Given a hosted relay, when a signed GitHub App delivery arrives, its signature is checked on the raw body before parsing or building a handler; given an installation event, the tenant store and registry show the decision (admitted, waitlisted, suspended, removed) as today, and the same decision function can be called directly with the same outcome and answer.
- Given hosted mode, when a request names a closed path it gets 404 plain `not found`; the App route is matched before the closed set; `/api/hosted/*` is served only when hosted with a store and a request the account routes do not claim falls through; the connection match runs after the closed set; a non-hosted `/api/hosted/*` request reaches the env handler; `/health` answers from the env handler in both modes.
- `createRelayRouter` keeps its exported name, arguments, options object and returned handler signature; its body is wiring and an ordered list of group handlers of the form `(req, res, url) => Promise<boolean>`, with the env handler last and no route branch outside a group.
- No router site writes a bare `writeHead(204)` or spells out its own reply status and content type; every reply and ack goes through the shared module from `!396`.
- The installation lifecycle is callable without an HTTP request: an invited install admits a tenant, an uninvited install is waitlisted and makes no tenant, an invite's offered runtime is used once and cleared on admission and on uninstall even when unused, an offered runtime the relay does not serve admits without one, suspend marks the tenant suspended, uninstall removes the tenant and waitlist, and a renamed account keeps its tenant while its old login fits nobody.
- `relay/dockerfile.test.ts` passes: every module the server reaches is copied into the image.
- An MR carrying either task weakens or deletes no existing assertion about a path, status, header or body; the 25 router cases stand with their assertions intact.

## Proof

- Before and after each task, reported in the MR: `wc -l relay/server.ts` (2,795 today), `createRelayRouter`'s length (394 today, `relay/server.ts:2309`–`:2702`), `relay/router.test.ts` (601 lines / 25 cases today), and the count of bare `writeHead(204)` sites and hand-built replies in the router (four acks today).
- Each task's MR names the moved router cases by describe and the new tests: task 1 the connection-group and order cases; task 2 the direct installation-decision cases (invited install, uninvited waitlist, runtime used once and cleared on uninstall, unavailable offered runtime, suspend, uninstall removing the tenant and clearing an unused invite runtime) and the order and hosting-gate cases.
- `npm run check:types`, `npm run lint`, `npm test`, and `tests/workflow.integration.ts` on the default-branch pipeline.
- `relay/dockerfile.test.ts` result in each task's MR, including that a new router module directory is copied as a directory.

## Open decisions

None.
