---
title: The webhook runs as named stages with one ack home
status: "status::draft"
kind: task
parent: relay-handler-seams
spec: relay-handler-seams
source_mr_iid: 320
split_from_mr_iid: 320
mr_iid: 397
---
# The webhook runs as named stages with one ack home

**Outcome:** the configured forge's webhook — `POST /hooks/github` when the env forge is GitHub, else `POST /hooks/gitlab` — is served by a handler of the console's shape whose transaction reads as named stages, authenticates per forge in the order each forge allows, keeps today's fallthrough and ack moments, and sends every one of its five 204s through `ackOnce`; no relay route writes a bare `writeHead(204)` outside that helper.
**Epic:** [Give each relay route its own handler](../../epics/relay-handler-seams/plan.md) — task 2 of 2. Read the epic first; it carries the stage list, the ack moments and the risks that shape this task.
**Spec:** `.slopkit/specs/relay-handler-seams/SPEC.md` — background only. Its webhook description predates the forge port and stored connections; the epic's stage list and per-forge auth supersede it.

## Problem and evidence

After task 1 the five read routes have their own handlers, but the webhook is still one branch inside the handler's remaining body. It now serves both forges — `POST /hooks/gitlab` with a token header and `POST /hooks/github` with an HMAC signature over the raw body — reads forge-neutral events, runs a background label-ensure stage for relay-managed repositories, and skips `ensureHook` for GitHub App connections. Its five 204 ack sites live directly in the branch (`relay/server.ts:1217`, `:1226`, `:1270`, `:1340`, and the guarded `:1382`), and its stage order and fallthrough are only legible by following the branch across unrelated route code. A missed ack is four deliveries away from an auto-disabled hook, and today the rule is five hand-written `writeHead(204)` calls.

The transaction surrounding dispatch can move without touching `handleAgentWebhook` (`relay/server.ts:1703`), which stays the dispatch body. Only the token check, body read, project resolution, stage order and ack moments move.

## In scope

- One webhook route-group handler of the form `(req, res, url) => Promise<boolean>` serving `POST /hooks/github` when the env forge is GitHub and `POST /hooks/gitlab` otherwise; any other path or method returns false and reaches the unknown-route 404.
- Authentication per forge, both fail closed when the secret is unset and both recorded through `recordWebhookRefusal`: GitLab checks `x-gitlab-token` before a byte of the body is read; GitHub checks `x-hub-signature-256` over the raw body (bounded at 4 MB) before parsing or dispatching, with `KIT_WEBHOOK_TOKEN` as the secret.
- The transaction as named stages called from one function in this order: `authenticate`, `readEvent` (bounded body read, GitHub HMAC check on the raw bytes before parsing, JSON parse, forge-neutral event/project/ref/token), `ensureHook` (background, skipped for a GitHub App connection), `ensureLabels` (background for a relay-managed repository, forced for a default-branch push), `handlePush`, `promptSubscriptions`, `handleIssueSync`, `handleAgentEvent`.
- Stage endings and fallthrough preserved: an ignored push (no sha, not deleted) acks and returns; a push acks before its sync and returns after it without dispatching, with the documenter trigger still not awaited in the request path; a subscription prompt acks before the store read and falls through; `handleIssueSync` ends the event after its reply; an issue event on a connection with `issuePipelines: false` acks and returns creating no pipeline; a `pipeline` event prompts subscriptions and still reaches the CI wake; a subscribed `merge_request` prompts and still dispatches carrying its prompt line with one 204 for the whole event; the agent stage acks only when nothing has answered yet.
- All five ack sites replaced by `ackOnce`, which writes only when nothing has started the response, so the guarded agent-stage call keeps its meaning.
- The dispatch body (`handleAgentWebhook` and its helpers, including the GitHub lane's issue open/close and in-progress wakes) and the wiring closures the transaction calls are passed into the webhook handler by injection from `createRelayHandler`; the handler module does not import `relay/server.ts`.
- The webhook's own failure answers stay in the handler: 401 `text/plain` `unauthorized` for an unauthenticated call on either forge; 500 with a plain body for a payload naming no project; 500 for a sync pipeline with no token; 400 for a body-parse failure or an oversized body when nothing has been sent yet; anything unexpected logs and answers 400.
- `createRelayHandler`'s ordered list ends with the webhook group, with the unknown-route 404 last, and holds no route branch.
- The webhook tests move out of `relay/server.test.ts` to a file beside the handler, assertions unchanged, and the per-stage auth, ack and fallthrough cases named below are pinned before the stages move.
- The image copies every module the server reaches; `relay/dockerfile.test.ts` covers the webhook module.

## Out of scope

- `handleAgentWebhook` and its helpers: they stay in `relay/server.ts`; only the transaction around them moves.
- `createRelayRouter` and its connection layer: hosted App deliveries, the hosted 404 set, `/api/hosted/*`, and its four bare 204s (connection-level deliveries, not webhook stage acks).
- The read routes, their shared reply module, console, operator, re-drive and health (task 1's scope), except that `ackOnce` gains its relay callers here.
- Any change to a path, method, status code, header or body; any change to who may call what; adding `no-store` / `nosniff` to relay replies.
- `relay/redrive.ts` request handling, `relay/console/app.ts` routes and its sign-out 204, hosted admin routes and console views.
- The dispatch mechanism seams, the observability ring, the event log and the dashboard renderer.
- An awaited documenter trigger in the request path.

## Risks and unknowns

- **Auth ordering differs by forge and is behaviour.** GitLab checks its token before a byte of the body is read; GitHub can only check its signature after the raw body is read, bounded at 4 MB, and must check before parsing or dispatching. The check: tests named for GitLab token 401 before the body and GitHub bad signature 401; a hoist above the body read or a move behind it fails them.
- **Ack ordering and ack count are behaviour.** The five moments are distinct, and a subscribed MR must still produce exactly one 204 with the documenter trigger not awaited. The check: pin a per-stage ack assertion before moving each stage — push acks before sync; ignored push acks and returns; subscription acks once; issue event on `issuePipelines: false` acks with no pipeline; agent stage acks only when nothing has answered yet. `ackOnce` must keep the guarded call's condition rather than turning it into an unconditional write.
- **The stages fall through; they do not chain by return value.** Only push, issue sync and the stored-connection issue event end the event before the agent stage. The check: pin the continuations with a test before moving the stage — a `pipeline` event still reaches the CI wake after prompting subscriptions, and a subscribed `merge_request` still dispatches with its prompt line.
- **The transaction needs wiring closures, not imports.** The webhook branch calls `ensureWebhookOnce`, `ensureLabelsOnce`, `runProjectPipeline`, `syncPushFromRef`, `buildDispatchDeps`, the subscription readers and prompter, `handleAgentWebhook`, the forge identity/connection helpers and the observability recorder; importing `relay/server.ts` from the handler module is a cycle. The check: the handler takes its dependencies through a wiring object built in `createRelayHandler`, and the module imports no server module.
- **A connection-scoped handler sees a connection-scoped env.** A stored-connection handler is built with connection deps and an env naming forge kind, host and tokens; the webhook reads the forge and tokens through them. The check: a connection-shaped webhook case proves GitHub and GitLab selection and tokens come from the handed deps.
- **The webhook's failure answers can be lost to the outer catch.** Moving them out of the branch without moving their tests hides whether they still answer from the handler. The check: tests for 500 missing project id, 500 missing token, 400 parse failure and 400 oversized body run against the webhook handler directly.
- **No assertion is weakened or deleted.** Each move compares the moved assertion set before and after; an assertion that changes is a declared behaviour delta and should not arise here.

## Dependencies

Task 1 ([relay-read-routes-own-handlers](../relay-read-routes-own-handlers/plan.md)) must land first: this task uses the shared reply and `ackOnce` module it introduces and appends the webhook handler to the ordered list it builds. Both tasks touch `relay/server.ts`, so they ship one at a time.

## Approach

Move the transaction, not the dispatch: the webhook handler receives a wiring object from `createRelayHandler` carrying the dispatch body and the closures the stages call, and reads forge identity through the deps it is handed rather than any module-level env. Inside it, one function calls the named stages in order, and the stages return whether the event continues rather than chaining values, so the two fallthrough cases read where the event goes on. All five 204s become `ackOnce(res)` calls at the same points in the same stages, so a missed ack shows as a missing `ackOnce` call rather than an absent `writeHead`. Failure answers stay in the handler beside the stage that raises them.

Rejected: partitioning per forge into separate handlers, which duplicates the stage order and the ack moments and hides where both forges agree. Rejected: keeping the webhook branch in `relay/server.ts` and extracting only `readEvent`, which leaves the transcript of the transaction split across two modules.

## Acceptance criteria

- Given the env forge is GitLab, `POST /hooks/gitlab` is served by the webhook handler and any other webhook path or method is not claimed by it and reaches the unknown-route 404; given the env forge is GitHub, `POST /hooks/github` is served and the GitLab path is not claimed.
- Given GitLab and a missing or wrong `x-gitlab-token`, the answer is 401 `text/plain` `unauthorized` and no byte of the body was read; with the token unset the request is refused and the refusal recorded.
- Given GitHub and a missing or bad `x-hub-signature-256`, the answer is 401 `text/plain` `unauthorized` and the refusal recorded; the signature is checked over the raw body, bounded at 4 MB, before any parse or dispatch; with the secret unset the request is refused and the refusal recorded.
- Given a payload naming no project, the answer is 500 with a plain body; given a sync pipeline with no token, the answer is 500; given a body that fails to parse or exceeds the bound while nothing has been sent yet, the answer is 400; an unexpected error logs and answers 400.
- The webhook transaction reads as the named stages `authenticate`, `readEvent`, `ensureHook`, `ensureLabels`, `handlePush`, `promptSubscriptions`, `handleIssueSync`, `handleAgentEvent`, called in that order from one function.
- Given a relay-managed repository, label ensure runs in the background; given a GitHub App connection, `ensureHook` is skipped; given a default-branch push, label ensure is forced.
- Given a push with neither sha nor a delete, it acks 204 and returns; given a push with a sha, it acks 204 before the sync and returns after the sync without dispatching, with the documenter trigger not awaited in the request path.
- Given a `pipeline` event, subscriptions are prompted and the event still reaches the CI wake; given a subscribed `merge_request`, subscriptions are prompted and dispatch still carries its prompt line, with exactly one 204 for the whole event.
- Given an issue sync on a connection with `issuePipelines` enabled, the event ends after its reply; given an issue event on a connection with `issuePipelines: false`, the answer is 204 and no pipeline is created.
- All five webhook 204s go through `ackOnce`, which writes only when nothing has started the response; no relay route writes a bare `writeHead(204)` outside the helper, while the console's sign-out 204 with `Set-Cookie` and the outer router's four 204s stay as they are.
- The webhook handler takes its dispatch body and wiring closures by injection and does not import `relay/server.ts`; `createRelayHandler`'s ordered list ends with the webhook handler before the unknown-route 404 and holds no route branch; `handleAgentWebhook` and its helpers are unchanged.
- The webhook tests live beside the handler with the same assertions as before, and the per-stage auth, ack and fallthrough cases named in Proof pass against the handler directly; `relay/router.test.ts` stays green and unchanged.
- `relay/dockerfile.test.ts` passes; `npm run check:types`, `npm run lint` and `npm test` pass, and `tests/workflow.integration.ts` passes on the default-branch pipeline.

## Proof

- Before and after, in the MR: `wc -l relay/server.ts`, `createRelayHandler`'s length, and `relay/server.test.ts` line and case counts; `createRelayRouter` and `relay/router.test.ts` reported unchanged.
- The moved webhook describe blocks and their case count, plus the total (server tests plus router tests) unchanged or grown, reported in the MR.
- Per-stage tests named in the MR for both forges: GitLab token 401 before the body, GitHub bad signature 401, push acks before sync, ignored push acks and returns, subscription acks once, pipeline prompt continues to the wake, subscribed MR prompts and dispatches with one 204, stored-connection issue event acks with no pipeline, GitHub App skips `ensureHook`, and the failure answers (500 missing project id, 500 missing token, 400 parse, 400 oversized body).
- A check that no bare `writeHead(204)` remains in the env handler or the extracted route modules, with the console sign-out 204 and the outer router's four reported as allowed.
- `relay/dockerfile.test.ts` result.
- `npm run check:types`, `npm run lint`, `npm test`, and the default-branch integration pipeline as the live proof of the shared transaction on the GitLab lane; the GitHub lane's proof is the unit suite and `relay/router.test.ts` staying green.

## Open decisions

None.
