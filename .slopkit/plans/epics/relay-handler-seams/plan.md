---
title: Give each relay route its own handler
status: "status::ready"
kind: epic
spec: relay-handler-seams
source_mr_iid: 308
split_from_mr_iid: 308
mr_iid: 320
---
# Give each relay route its own handler

**Outcome:** `createRelayHandler` wires its dependencies and returns an ordered list of route-group handlers. Health, events, re-drive, console, operator and webhook each live in a handler of the form `(req, res, url) => Promise<boolean>`; the webhook serves both forges and its transaction reads as named stages; one shared helper owns relay replies and one owns the 204 ack. Every request answers with the same status, headers and body as today. The outer connection router (`createRelayRouter`) is left as it is.

**Spec:** `.slopkit/specs/relay-handler-seams/SPEC.md` — background. Its counts and route list predate the forge port, stored connections and hosted mode; the numbers and routes below were re-read from main (`5dd75d4`) and supersede it.

**Delivery shape:** medium · epic + two tasks · read routes and the webhook transaction are each a reviewable extraction, and the webhook's per-forge auth and ack moments make it worth its own reviewer.

## Problem and evidence

`createRelayHandler` is 730 lines (`relay/server.ts:705`–`:1434`): 254 lines of wiring (`:705`–`:958`) and a 476-line returned arrow (`:959`–`:1434`) that branches for health, `/api/events`, `/api/redrive`, the console, `/api/operator/*` and the webhook. The webhook branch now serves both forges — `POST /hooks/gitlab` with a token header and `POST /hooks/github` with an HMAC signature over the body — reads forge-neutral events, runs a background label-ensure stage for relay-managed repositories, and skips `ensureHook` for GitHub App connections. The re-drive route, the forge port, labels and hosted mode all landed inside that body the same way every earlier route did.

Counts from main today:

- Five 204 ack sites in the returned arrow: `:1214` (a push with neither sha nor a delete, ignored), `:1223` (push ack before the sync), `:1267` (subscription ack before the store read), `:1337` (an issue event on a connection with `issuePipelines: false`), and the guarded `:1379` (agent stage, only when nothing has answered yet).
- Ten constructed JSON replies spell out status and content type inline (`:978`, `:988`, `:1001`, `:1034`, `:1044`, `:1054`, `:1070`, `:1082`, `:1103`, `:1122`), plus one pass-through reply that forwards a created pipeline's status and body (`:1364`). The console keeps its own private `sendJson` / `sendHtml` (`relay/console/app.ts:945` / `:957`) with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; the relay's inline replies set neither.
- `relay/server.test.ts` is 4,752 lines with 190 cases; its describes follow the routes and the webhook's behaviours, but every route is reachable only through the assembled handler.

`createRelayRouter` (`relay/server.ts:2295`–`:2681`, 387 lines, tested in `relay/router.test.ts`, 547 lines / 23 cases) is the outer router that sits in front of the env handler: hosted mode's `/hooks/github/app` delivery, the hosted 404 set, `/api/hosted/*` account routes, and `/hooks/<forge>/<connection>` per-connection handlers built from `createRelayHandler`. It is a separate layer and this epic does not touch it (see Out of scope).

## What the epic delivers

- One relay reply module holding `sendJson`, `sendText`, `sendHtml` and `ackOnce`, shared by the relay routes and the console. Each helper writes the same headers its call site writes today; the console keeps `no-store` and `nosniff` by passing them, not by the helper adding them.
- Six route-group handlers with the console's shape, each reading as its own authority, answer timing and failure path:

| Group | Owns | Auth |
| --- | --- | --- |
| health | `GET /health` | none |
| events | `GET /api/events` | webhook token `x-gitlab-token`, fail closed when unset |
| re-drive | `POST /api/redrive`, delegating request handling to `relay/redrive.ts` | same webhook token, fail closed |
| console | every path the existing `handleConsole` claims (`/auth/*`, `/api/session`, `/api/inbox`, `/api/task*`, `/api/specs`, `/api/projects`, `/api/state`, `/debug`, `/`) — mounted, not rewritten | console session, with its own origin checks |
| operator | `/api/operator/*`: `env`, `projects`, `mrs`, `start` and the no-JS form reply, plus the 404 JSON for an unknown path on the prefix; `handleOperatorStart` and the list routes keep their signatures | relay bearer or console session; the whole prefix answers 401 before any 404 |
| webhook | `POST /hooks/github` when the env forge is GitHub, else `POST /hooks/gitlab`; any other path or method falls through to 404 | GitLab: `x-gitlab-token`, checked before the body is read; GitHub: `x-hub-signature-256` HMAC over the raw body with `KIT_WEBHOOK_TOKEN` as the secret; both fail closed when unset |

- The webhook transaction as named stages: `authenticate` (GitLab token, before any byte is read), `readEvent` (bounded body read; for GitHub the HMAC check on the raw bytes before parsing; JSON parse; forge-neutral event, project, ref, token), `ensureHook` (background, skipped for a GitHub App connection), `ensureLabels` (background for a relay-managed repository, forced for a default-branch push), `handlePush`, `promptSubscriptions`, `handleIssueSync`, `handleAgentEvent`. Some stages end the event (push after its sync, issue sync after its reply, an issue event on a connection with `issuePipelines: false` after its 204) and some do not: a `pipeline` event prompts subscriptions **and** still falls through to the wake, and a subscribed `merge_request` prompts and still dispatches carrying its prompt line. `ackOnce` is the one home for the five 204s and writes only when nothing has been sent yet, so the agent stage's guarded call keeps its meaning.
- `handleAgentWebhook` stays the dispatch body in `relay/server.ts` (now including the GitHub lane's issue open/close and in-progress wakes) and is injected into the webhook handler by the wiring rather than imported by it.
- `createRelayHandler` reduced to its wiring and the ordered router, with no route branch in it. Route order is unchanged: health, events, re-drive, console, operator prefix (401 then routes then 404), webhook, unknown-route 404 last.
- Each group's tests moved out of `relay/server.test.ts` to a file beside its handler, assertions unchanged, harness shrunk. `relay/router.test.ts` stays as it is.
- The image copies every module the server reaches, with `relay/dockerfile.test.ts` covering the new route module files and the directory they live in.

## Out of scope

- **`createRelayRouter` and its connection layer.** It resolves stored connections, tenants, secrets and token providers, serves the hosted App's deliveries, closes env-tenant paths in hosted mode and runs `/api/hosted/*`. It already delegates to handlers built by `createRelayHandler`, so giving its connection dispatch the group shape would drag tenant and secret behaviour into a structural epic. Its four bare 204s are router-level answers (a delivery naming no repository, an uninstalled App, a recorded hosted event, an App delivery naming no account), not webhook stage acks. The ack criterion therefore covers the env handler's routes and the extracted route modules, not `createRelayRouter`; a later spec can take the outer router on its own.
- Any route, method, status code, header or body change; no new endpoint; no change to which forge serves which path.
- Any change to who may call what: same tokens, fail-closed rules, signature check and session gate.
- `handleAgentWebhook` and its helpers: they stay in `relay/server.ts`, including the GitHub lane's issue close and in-progress wakes. Only the transaction around them moves.
- `relay/redrive.ts` request handling and `relay/console/app.ts` routes and boundary, hosted admin routes and console views; only the console's two private reply helpers move to the shared module. The console's sign-out 204 carries `Set-Cookie` and is not an ack.
- The dispatch mechanism seams (`relay/dispatch.ts`), the observability ring, the event log and the dashboard renderer.
- Adding the console's `no-store` / `nosniff` pair to relay replies (a separate declared delta if wanted).

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | Every read route answers from its own handler | — | health, events, re-drive, console and operator each have a `(req, res, url) => Promise<boolean>` handler; replies go through one shared helper, shared with the console, and `ackOnce` exists; `createRelayHandler` returns an ordered list in today's order; their tests live beside the handlers |
| 2 | The webhook runs as named stages with one ack home | 1 | the webhook group serves the configured forge at `/hooks/github` or `/hooks/gitlab`, authenticates per forge (GitLab token before the body, GitHub HMAC on the raw body, both fail closed and recorded), runs `ensureHook`, `ensureLabels`, `handlePush`, `promptSubscriptions`, `handleIssueSync`, `handleAgentEvent` from one function with today's fallthrough, acks all five sites through `ackOnce`, takes the dispatch body and wiring closures by injection, and moves its tests beside it |

Task boundaries:

- Task 1 owns the shared reply/ack module, the console's two private helpers pointing at it, the five non-webhook groups, the ordered router and the route order tests. It leaves the webhook branch in place as the last handler, so its bare 204s remain until task 2.
- Task 2 owns the webhook group for both forges, its stage order, body read and failure answers, the ack moments and the webhook tests. It does not change `handleAgentWebhook`'s body, and it passes that body plus the webhook's wiring closures in from `createRelayHandler`.

Why this order: the shared reply module is the contract both tasks use, and its header behaviour is proved first by the console and the read routes; the relay's only 204s live in the webhook, so task 2 is `ackOnce`'s first relay caller and replaces all five sites at once. Both tasks touch `relay/server.ts`, so they ship one at a time.

## Risks that shape the split

- **Auth ordering differs by forge and is behaviour.** GitLab checks its token before a byte of the body is read; GitHub can only check its signature after the raw body is read, bounded at 4 MB, and must check it before parsing or dispatching. Both fail closed when the secret is unset and both record the refusal through `recordWebhookRefusal` so the refused-webhooks report still names them. Task 2 must not hoist the GitHub check above the body read or move the GitLab check behind it.
- **Ack ordering and ack count are behaviour.** Task 2 pins a per-stage ack assertion before moving each stage. The five moments are distinct: an ignored push (no sha, not deleted) acks and returns; a push acks before the sync and returns after it without dispatching; subscriptions ack before the store read and fall through; an issue event on a connection with `issuePipelines: false` acks and returns; the agent stage acks only when nothing has answered yet. A subscription-prompted MR must still produce exactly one 204, and the documenter trigger stays un-awaited in the request path. `ackOnce` must keep the guarded call's conditional without turning it into an unconditional write.
- **The stages fall through, they do not chain by return value.** Only push, issue sync and the stored-connection issue event end the event before the agent stage. A `pipeline` event prompts subscriptions and must still reach the CI wake; a subscribed `merge_request` prompts and still dispatches with its prompt line; `handleIssueSync` is disabled on connections with `issuePipelines: false`. Task 2 pins those continuations with a test before moving the stage.
- **The webhook group needs wiring closures, not imports.** Today the webhook branch calls `ensureWebhookOnce`, `ensureLabelsOnce`, `runProjectPipeline`, `syncPushFromRef`, `buildDispatchDeps`, the subscription readers/prompter, `handleAgentWebhook`, the forge identity/connection helpers and the observability recorder, all built in `createRelayHandler` or defined in `relay/server.ts`. Task 2 hands them in through the handler's wiring object; importing `relay/server.ts` from the handler module is a cycle.
- **The webhook failure answers stay its own.** GitLab and GitHub unauthenticated requests answer 401 `text/plain` `unauthorized`; a payload naming no project answers 500 with a plain body; a sync pipeline with no token answers 500; a body-parse failure or an oversized body answers 400 when nothing has been sent yet; everything unexpected logs and answers 400. Task 2 tests these in the webhook handler rather than relying on the outer catch.
- **`connection` and its readers are part of the handler contract.** A stored-connection handler is built with `connection` deps and a connection-scoped env (forge kind, host, tokens); the webhook and the operator gate read through them. An extraction that reaches for `env` or the env forge directly breaks the connection handler, which is `createRelayRouter`'s unit even though the router itself is out of scope.
- **Route order is behaviour.** Health, events and re-drive answer before the console; the console claims `/` and its own `/api/*` paths; the operator prefix answers 401 rather than falling through and 404s only after auth; the webhook path is matched before the unknown-route 404, which is last. Hosted mode's 404s and `/api/hosted/*` are answered by the outer router before this handler is reached, so the list's order is unchanged in both modes. Task 1 keeps that sequence and its tests assert it.
- **`RelayDeps` is the test contract.** Each handler takes what it needs from the deps object it is handed; an extraction that reads `env` directly breaks the seam silently.
- **The operator gate calls `consoleSession` per request.** Task 1 preserves the call site and failure path; the 401-not-404 rule for the whole prefix is deliberate.
- **Reply headers differ between callers.** The shared helper must not add the console's `no-store` / `nosniff` to relay routes. Task 1 pins both header sets.
- **The Dockerfile copies relay modules by name.** `relay/dockerfile.test.ts` walks the server's imports; each task updates the image copy list in the same change, copying the new route directory as a directory the way `relay/console` is copied.
- **No assertion is weakened or deleted.** Each task compares the moved assertion set before and after; an assertion that has to change is a declared behaviour delta.

## Acceptance criteria

- Every existing request to `/health`, `/api/events`, `/api/redrive`, `/api/operator/*`, `/hooks/gitlab`, `/hooks/github` and the console paths gets the same status, headers and body as before, including the operator prefix's 401, the console's `no-store` / `nosniff` pair, GitHub's 401 on a bad signature and GitLab's 401 before its body is read.
- `createRelayHandler` wires its deps and returns an ordered list of group handlers in today's order; its returned function holds no route branch.
- Each of health, events, re-drive, console, operator and webhook has a handler of the form `(req, res, url) => Promise<boolean>`, and reading one tells who may call it, when it answers and what it does on failure.
- The webhook's stages appear as named functions called from one function, keep their fallthrough and ack moments for both forges, and a missed ack is visible as a missing `ackOnce` call rather than an absent `writeHead`.
- One ack helper exists for the env handler's routes and the extracted route modules; no relay route writes a bare `writeHead(204)` outside it. The console's sign-out 204 carries `Set-Cookie` and the outer router's four 204s answer connection-level deliveries with no repository, no tenant or no account; those stay as they are.
- A `pipeline` event still prompts its subscriptions and then reaches the CI wake; a subscribed `merge_request` still prompts and then dispatches, with one 204 for the whole event; an issue event on a connection with `issuePipelines: false` still acks and creates no pipeline.
- Constructed JSON replies in the env handler go through the shared helper, shared with the console rather than copied, and each reply keeps the headers it sent before.
- `relay/dockerfile.test.ts` passes: every module the server reaches is copied into the image.
- An MR carrying either task shows no test assertion about a path, status, header or body weakened or deleted.
- `npm run check:types`, `npm run lint` and `npm test` pass, and `tests/workflow.integration.ts` passes on the default-branch pipeline.

## Proof

- Before and after at each task, reported in the MR: `wc -l relay/server.ts` (2,770 today), `createRelayHandler`'s length (730 today: 705–1434, 254 wiring and 476 routing), and `relay/server.test.ts` (4,752 lines / 190 cases today). `createRelayRouter` (387 lines) and `relay/router.test.ts` (547 lines / 23 cases) are reported unchanged.
- The route-group test files beside each handler; the moved case count by describe and the total stay the same or grow (server tests plus router tests), reported in the MR.
- Task 2 reports the per-stage auth, ack and fallthrough tests by name for both forges: GitLab token 401 before the body, GitHub bad signature 401, push acks before sync, ignored push acks and returns, subscription acks once, pipeline prompt continues to the wake, subscribed MR prompts and dispatches, stored-connection issue event acks with no pipeline, GitHub App skips `ensureHook`, and the failure answers (500 missing project id, 500 missing token, 400 parse, 400 oversized body).
- `tests/workflow.integration.ts` on the default-branch pipeline is the live proof for the shared transaction on the GitLab lane; the GitHub lane has no live integration run, so its proof is the unit suite and `relay/router.test.ts` staying green.
- `relay/dockerfile.test.ts` result in each task's MR, including that the new route directory is copied as a directory.

## Open decisions

None.
