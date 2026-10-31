---
title: Start an operator session from the relay, with the secrets and MR context it needs
status: "status::draft"
kind: task
spec: relay-operator-session-start
source_mr_iid: 84
split_from_mr_iid: 84
mr_iid: 85
---
**Spec:** `.slopkit/specs/relay-operator-session-start/SPEC.md` (source MR !84). Medium, one task by design. The env helper, the endpoint, the dashboard panel and the docs share one contract and ship together.

**Outcome.** A human opens the relay dashboard, picks a project (and optionally one of its open MRs), clicks Start, and gets a live `agency-operator-<id>` session that can immediately talk to its model and post on that MR. Today none of that is possible: there is no start endpoint, `operatorCreateEnv` forwards no model key, and a relay-started session has no `CI_PROJECT_ID` so `mr_comment` addresses the wrong project.

## What the code does today (checked against `main`)

- `operatorCreateEnv` (`src/runtime/operator-env.ts:50`) leaves out `DEEPSEEK_API_KEY`, `KIT_WEBHOOK_TOKEN`, `BRAVE_API_KEY`, `KIT_OPERATOR_REPO_URL`; it sets `GITLAB_HOST` only when something else was forwarded, and treats `KIT_SESSION_NAME` as non-substantive.
- `createOperatorSession` (`relay/dispatch.ts:648`) is the mention path: it always derives the key via `mentionConversationKey` and returns a session; it never prompts an existing one, and it sets no `CI_*` env.
- `dispatchOperatorStart` (`src/cli/operator-start.ts:48`) is the CLI start: `getByName` → prompt when `running|idle|creating` → delete when dead → create. `LIVE_STATUSES` lives there, unexported. It sets no `CI_*` env and no MR context.
- `mentionContextLines` and `mrReplyLine` are already module-private helpers in `relay/dispatch.ts` and are exactly the MR block the start prompt needs (`operatorMentionPrompt`, line 213).
- `relay/server.ts` routes: `/health`, `/api/state`, `/` then `POST /hooks/gitlab`; everything else 404s. The dashboard's saved token is **`localStorage` only** (`relay/web.ts:210`). No cookie exists yet, so the "UI cookie" in the SPEC is new work, not something to reuse.
- `relay/web.ts` renders panels from `DashboardView`; `refresh()` polls `/api/state` every 4s and rewrites `#sessions` / `#events` / `#logs` in place.
- `deploy.nix` already carries `KIT_WEBHOOK_TOKEN`, `RIG_RUNTIME_*`, `KIT_TOKEN_OPERATOR`, `FLUE_DATABASE_URL`. It lacks `DEEPSEEK_API_KEY`, `BRAVE_API_KEY`.
- Three guard tests constrain the secrets step: `scripts/assert-required-env.test.ts` ("covers every ref deploy.nix reads from variables") fails on any new `variables.X` that is neither in `REQUIRED` nor in its `notYetGuarded` list, and it also checks `GUARD_REQUIRED_REFS` matches `REQUIRED`.

## Steps

1. **`src/runtime/operator-env.ts`: the missing forwards.** Add, each only when non-empty after trim: `DEEPSEEK_API_KEY`, `BRAVE_API_KEY`, `KIT_OPERATOR_REPO_URL`; `KIT_WEBHOOK_TOKEN` from `KIT_WEBHOOK_TOKEN || GITLAB_WEBHOOK_TOKEN` (normalised to `KIT_WEBHOOK_TOKEN`, the name the operator-kit layer declares); `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` under the same forward-when-present rule. Keep the `undefined` return for a non-substantive env (`KIT_SESSION_NAME` still does not count). Do **not** derive `DEEPSEEK_API_KEY` from a legacy name. One input per output. Add `operatorEnvAudit(env)` → `{ name, present }[]` over exactly nine names (`GITLAB_TOKEN`, `KIT_MEMORY_GROUP`, `FLUE_DATABASE_URL`, `RIG_RUNTIME_URL`+`RIG_RUNTIME_TOKEN` as a pair, `DEEPSEEK_API_KEY`, `BRAVE_API_KEY`, `KIT_WEBHOOK_TOKEN`, `KIT_OPERATOR_REPO_URL`; the pair counted as one, so the list has nine entries), built from the same predicate as the forwards so the two cannot drift. Return only names and booleans.
2. **`relay/dispatch.ts`: `startOperatorSession()`.** Live beside `createOperatorSession`, sharing `operatorChatStackUrl()`, `operatorCreateEnv`, `wakeMarker` and the MR context lines. Signature `startOperatorSession(input: { projectId: string; mrIid?: number; mr?: { title; url; author; branch; labels }; conversationId: string; prompt?: string }, deps)` → `{ action: "create" | "prompt"; id; name }`.
   - `getByName(agencyOperatorSessionName(id))`; live → `prompt` and return `action: "prompt"`. Reuse the CLI rule (`running|idle|creating`) by exporting `LIVE_STATUSES`/a `isLiveStatus` from `src/cli/operator-start.ts` or moving it to `src/runtime/session.ts`. Pick one home, do not copy the set. A parked (`stopped`/`suspended`/`archived`) session follows `resumeIfParked` before the prompt, as the mention path does.
   - Dead → `delete` then `create` with `workdir: { kind: "clone", url: operatorChatStackUrl(), ref: "main" }`, `context.mode = "start"`, and `env` = `operatorCreateEnv(process.env, { ownerSession: name })` plus `CI_PROJECT_ID=<projectId>` and, with an MR, `CI_MERGE_REQUEST_IID=<mrIid>`. Apply the CI vars **after** the helper's output (the helper never sets them today, so no override, but say so in a comment).
   - Prompt text: `buildStartPrompt(id)` (reuse the CLI's) plus, with an MR, the block from step 4, plus a line stating a project-only start cannot reply on an MR (no iid), which is the UI warning in words.
   - Do not touch `createOperatorSession`, `mentionConversationKey` or the mention path.
3. **Derived ids.** `defaultConversationId({ projectId, mrIid })` → `${mrIid}-${projectId}` with an MR, else `${yyyy-mm-ddThhmmss}-${projectId}` (UTC, no colons so the Rig session name is URL-safe), both through `assertConversationId`. Same key as `mentionConversationKey` for an MR, so a start on a mentioned MR joins that conversation. Intended.
4. **Prompt builders.** Extract the MR block of `operatorMentionPrompt` as exported `operatorMrContextLines(input)` (project path, MR title, URL, author, plus the reply line) and have both prompts call it, so the mention and start prompts cannot drift. Export `buildStartPrompt` from where the CLI keeps it rather than re-declaring it in `relay/dispatch.ts`.
5. **`relay/server.ts`: three GETs and one POST, before the `/hooks/gitlab` branch.**
   - `requireStartAuth(req, env)`: accept the `kit_relay_token` cookie (HttpOnly, Secure, SameSite=Strict, timing-safe compare) and also a plain `Authorization: Bearer <RIG_RUNTIME_TOKEN>` header, which keeps curl and tests usable. Decided on MR !85: the UI uses the cookie, not a token field. It sets the cookie through a new `POST /api/session` that stores the typed token. The dashboard's saved token lives in `localStorage`, so today there is nothing to check. That route is a new endpoint; state it in the MR body.
   - `POST /api/operator/start`, body `{ projectId, mrIid?, conversationId?, prompt? }` → `200 { action, name, id, sessionUrl }`; `400` (non-numeric `projectId`, non-positive `mrIid`, id failing `assertConversationId`, `mrIid` not belonging to `projectId`, checked with one GitLab read before anything is created); `401`; `409` a live session with that name but a conflicting id; `502` create not accepted. Cap `prompt` length (e.g. 8000) and reject non-object bodies. Missing `RIG_RUNTIME_URL`/`RIG_RUNTIME_TOKEN` logs one startup warning and every start then returns `502` with a clear message, never a 500.
   - `GET /api/operator/projects` → proxy `GET /projects?membership=true&per_page=100&simple=true` with the relay token, map to `{ id, path, name }`, 60s cache. `GET /api/operator/mrs?projectId=` → `/projects/:id/merge_requests?state=opened&per_page=20` → `{ iid, title, url, author, branch, labels }`, 25s cache, cached per project. `GET /api/operator/env` → `operatorEnvAudit(env)`. All three behind `requireStartAuth`; a GitLab failure is `{ error }` + 502 so the panel can say "list unavailable" instead of rendering an empty picker.
6. **`relay/web.ts`: the start panel above Sessions.** A `<form method="post" action="/api/operator/start">` with: project `<select>` (from the proxy), MR `<select>` (empty option = project only), conversation-id input prefilled from the derived default and read-only until "customize", optional prompt `<textarea>`, Start button. Render inline result (`action`, session name, link to `${runtimeUrl}/sessions/<name>`) and any `4xx`/`502` message verbatim. Readiness list from `/api/operator/env`: missing secret is a warning chip, not a blocker; say a project-only start cannot reply on an MR. The start result is pushed into Recent events via the relay log (`relayLog`/observability) so the 4s `refresh()` shows it and form state is untouched. Without JS the form still POSTs (HTML response, not JSON, when the request is not `Accept: application/json`). Escape everything interpolated (`esc`, already in `web.ts`); no secret values in the DOM ever.
7. **`deploy.nix` + guard + docs.** `deploy.nix` gains `DEEPSEEK_API_KEY` and `BRAVE_API_KEY` from Push variables. Declare both in `deploy.nix` and in `deploy`'s `variables:` map the way the token refs are, or the folded refs reach the job empty. Guard `DEEPSEEK_API_KEY` only: add it to `REQUIRED` in `scripts/assert-required-env.ts` **and** to `GUARD_REQUIRED_REFS` in `.gitlab-ci.yml` (the drift test enforces the match). List `BRAVE_API_KEY` in the test's `notYetGuarded`; a missing one only disables `web_search`. `relay/README.md`: secrets table matches `deploy.nix`; rewrite "The acceptor must **not** receive model API keys" to "holds the operator's model key and only that one"; replace the "never create one" line (L32) with the start path; document `POST /api/operator/start` and the start panel, and say plainly the relay is a secret holder now.

## Acceptance

- `operatorCreateEnv` forwards the new keys when present, omits them when absent, still returns `undefined` for an empty env, and `operatorEnvAudit` lists exactly nine names with booleans, and a grep of the returned object for a planted token value finds nothing. Covered in `src/runtime/operator-env.test.ts`.
- `startOperatorSession`: no existing session → `create` named `agency-operator-<projectId>` (project-only) or `agency-operator-<mrIid>-<projectId>`, cloning `slopkit/chat-stack`, with the forwarded env and, with an MR, `CI_PROJECT_ID` + `CI_MERGE_REQUEST_IID`; live session → `prompt`; parked → resumed then prompted; dead → deleted then created. Unit-tested in `relay/dispatch.test.ts` with a fake client, as the existing operator tests do.
- `POST /api/operator/start`: no/incorrect bearer → 401; bad `projectId`, `mrIid <= 0`, bad conversation id → 400; an MR iid that does not belong to `projectId` → 400 with zero `create`/`prompt`/`delete` calls on the fake runtime; valid → 200 with `action`, `name`, `id`, `sessionUrl`; create refused by the runtime → 502. Covered in `relay/server.test.ts` (GitLab client mocked, as the existing cases do).
- `GET /api/operator/projects` and `/mrs` return the trimmed shapes from a mocked GitLab and reuse the cache on a second call inside the TTL; upstream failure → 502 `{ error }`.
- New `relay/web.test.ts` renders the panel with projects, MRs and the nine-name readiness list, and escapes `<script>`-shaped values in a project name / MR title / conversation id / error message.
- `relay/README.md` no longer says "never create one" for operator sessions, its secrets table matches `deploy.nix`, and `scripts/assert-required-env.test.ts` passes with the new refs.
- `npm run check:types`, `npm test` locally.

## Risks

- **More secrets on the relay.** The relay now holds the operator's model and Brave keys; it already held `RIG_RUNTIME_TOKEN`, so the pod's credential set grows wider. Step 7 covers the mitigation and the docs.
- **Cookie auth is new.** `requireStartAuth` and `POST /api/session` are the first place in the relay that writes a cookie. Keep the cookie `HttpOnly; Secure; SameSite=Strict` and compare in constant time; a browser-only token still means anyone holding it can start sessions.
- **Public dashboard vs Authelia.** `sso.enable = false` in `deploy.nix` for webhook reachability. Not decided here. `sso.enable = false` stays as it is, so `/api/operator/*` is reachable to anyone holding the token, over the public relay host. Switching on Authelia would also wall off the webhook path the relay exists for, so it needs its own design (for example an SSO exemption for `/hooks/*`). Not in this task.
- **Proxy load.** 60s project cache and 25s per-project MR cache on a 4s poll. Do not drop them.
- **Project-only starts cannot post.** `toolContextFromEnv` needs an iid, so the UI says a project-only start cannot reply on an MR.

## Out of scope

Starting other roles from the relay, a general relay admin UI, changing the mention path or `operator-start`, and replying on an MR a session was not started with.

## Decisions (settled on MR !85)

1. `DEEPSEEK_API_KEY` is a required deploy ref. `BRAVE_API_KEY` is forwarded but not guarded.
2. Cookie auth, via a new `POST /api/session` setting an HttpOnly `kit_relay_token` cookie.
3. SSO stays off. `/api/operator/*` is reachable to anyone with the token; putting it behind Authelia is a separate change.
