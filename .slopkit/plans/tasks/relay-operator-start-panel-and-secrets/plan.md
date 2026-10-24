---
title: Start an operator session from the relay, with the secrets and MR context it needs
status: "status::draft"
kind: task
spec: relay-operator-session-start
source_mr_iid: 84
split_from_mr_iid: 84
---
**Spec:** `.slopkit/specs/relay-operator-session-start/SPEC.md` (source MR !84). Size: medium; a single task, deliberately — the env helper, the endpoint, the dashboard panel and the docs share one contract and must ship together.

**Outcome.** A human opens the relay dashboard, picks a project (and optionally one of its open MRs), clicks Start, and gets a live `agency-operator-<id>` session that can immediately talk to its model and post on that MR. Today none of that is possible: there is no start endpoint, `operatorCreateEnv` forwards no model key, and a relay-started session has no `CI_PROJECT_ID` so `mr_comment` addresses the wrong project.

## Why one task, not three

A start endpoint in front of a session that cannot reach its model is a worse answer than no endpoint. `operatorCreateEnv` (env), `startOperatorSession` (dispatch) and the panel (UI) are the same change seen from three sides; splitting them would mean merging code that is not verifiable until its sibling lands.

## Steps

1. **`src/runtime/operator-env.ts` — the missing forwards.** Add `DEEPSEEK_API_KEY`, `KIT_WEBHOOK_TOKEN` (or `GITLAB_WEBHOOK_TOKEN` when that is what the environment carries), `BRAVE_API_KEY`, `KIT_OPERATOR_REPO_URL`, plus `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` under the layer's existing forward-when-present rule. Keep the helper returning `undefined` when nothing substantial is set (`KIT_SESSION_NAME` does not count). Add `operatorEnvAudit(env)` returning `{ name, present }[]` for all nine operator secrets — names and booleans only, never values.
2. **`relay/dispatch.ts` — `startOperatorSession()`.** Sit it beside `createOperatorSession` so it shares those helpers rather than reimplementing them. Model it on `dispatchOperatorStart`: get by name, prompt when live, delete + create when dead, clone `slopkit/chat-stack` at `main` (`OPERATOR_REPO_URL_DEFAULT`, overridable by `KIT_OPERATOR_REPO_URL`). With an MR, add `CI_PROJECT_ID` and `CI_MERGE_REQUEST_IID` to the create env and append the MR block to the prompt. Derive the conversation id when the caller omits one: `<mrIid>-<projectId>` for an MR pick, `<yyyy-mm-ddThhmmss>-<projectId>` for a bare project pick; a caller-supplied id wins. Both shapes must satisfy `assertConversationId`.
3. **`relay/server.ts` — `POST /api/operator/start`.** Place it before the `/hooks/gitlab` branch. Body `{ projectId, mrIid?, conversationId?, prompt? }`; responses `200 { action: "create" | "prompt", name, id, sessionUrl }`, `400` bad input, `401` missing/incorrect bearer, `409` live-session id conflict (name it), `502` create not accepted. Auth is the existing bearer `RIG_RUNTIME_TOKEN` or the UI cookie, via one `requireStartAuth(req, env)`. `projectId` must be a numeric GitLab project id; `mrIid` a positive integer confirmed to belong to that project (a mismatch is a 400 and creates nothing). Missing `RIG_RUNTIME_URL`/`RIG_RUNTIME_TOKEN` is a startup warning, not a per-request 500. The endpoint calls `operatorCreateEnv`; it never builds env inline.
4. **Prompt builders.** Extract the MR block of `operatorMentionPrompt` into an exported `operatorMrContextLines` and reuse it in `buildStartPrompt`, so the mention and start prompts cannot drift. The probe is the same one `operatorMentionPrompt` carries — the session must know the project, title, url, author and note without a re-fetch.
5. **`relay/web.ts` — the start panel above Sessions.** A `<select>` from `GET /api/operator/projects` (relay-proxied `GET /projects?membership=true&per_page=100&simple=true` with `RELAY_GITLAB_TOKEN`, returning `{ id, path, name }`, cached 60s). On project change, `GET /api/operator/mrs?projectId=<id>` (relay-proxied opened MRs, `{ iid, title, url, author, branch, labels }`, cached 25s); an empty MR pick is the project-only start. A conversation-id input prefilled with the derived default and read-only until "customize". A Start button that POSTs and renders action, session name and a link to `${runtimeUrl}/sessions/<name>` inline. `GET /api/operator/env` feeds a readiness list from `operatorEnvAudit` — a missing secret is a warning chip, not a blocker. Keep the 4s poll; the result becomes a line in Recent events and must not clobber form state. A `<form>` that works without JS for the POST; a 4xx renders its message verbatim. Escape every interpolated value.
6. **Deploy + docs.** `deploy.nix` gains `DEEPSEEK_API_KEY`, `BRAVE_API_KEY`, `KIT_WEBHOOK_TOKEN` (and keeps `KIT_TOKEN_OPERATOR`, `FLUE_DATABASE_URL`, `RIG_RUNTIME_URL`, `RIG_RUNTIME_TOKEN`) from Push variables, and every ref `deploy` consumes is proven present by `kit:assert-secrets`. Rewrite `relay/README.md`'s secrets table and its "must not receive model API keys" sentence: the relay now holds the operator's model key and only the operator's. Replace the "never create one" line about operator sessions (L32) with the start path. Say plainly that the relay is a secret holder now.

## Acceptance

- `operatorCreateEnv` forwards the four new keys when present, omits them when absent, and still returns `undefined` for an empty env; `operatorEnvAudit` lists exactly nine names, each present/missing, and grepping the returned object for a token value finds nothing. Covered by `src/runtime/operator-env.test.ts`.
- `POST /api/operator/start` without a bearer is 401. With a bearer and a valid project id it creates `agency-operator-<id>` cloning `slopkit/chat-stack`, with the new env and — with an MR — `CI_PROJECT_ID` + `CI_MERGE_REQUEST_IID`.
- A second start with the same id prompts the live session and returns `action: "prompt"`; a start against a `stopped` session follows the existing resume/create rule and says which in the response.
- An MR iid that does not belong to the given project is a 400 and creates nothing.
- `relay/web.test.ts` renders the panel with projects, MRs and the nine-secret readiness list, escaping every interpolated value.
- `relay/server.test.ts` covers auth, validation, the project/MR mismatch, create vs prompt, and the two proxy response shapes (GitLab client mocked, as the existing relay tests do).
- `relay/README.md` no longer says "never create one" for operator sessions and its secrets table matches `deploy.nix`.
- Typecheck plus the relay and operator-env suites; `npm test` locally.
- Manual, on a review app: start on `slopkit/agency` + one open MR, have the session post one `mr_comment` on that MR (proves the `CI_*` env reaches the tools); then start with a project only and get an answer to a prompt (proves the model key).

## Decided, do not re-open

Start is human-only and authenticated; the endpoint is unreachable from a GitLab webhook and does not run on `@kit-operator` mentions. MR targeting is env (`CI_PROJECT_ID` / `CI_MERGE_REQUEST_IID`), not a new tool argument. The workdir clone stays `slopkit/chat-stack`; a start never clones the picked project. The dashboard only ever shows secret *names*, never values.

## Risks to record in the MR body

Forwarding the operator's model and Brave keys widens the relay pod's blast radius (`RIG_RUNTIME_TOKEN` already gave it supervisor authority). Mitigate by forwarding only the operator's keys, keeping the audit endpoint name-only, and saying so in `relay/README.md`. Whether `/api/operator/*` should sit behind Authelia (`sso.enable` is `false` today for webhook reachability) is a deploy decision to raise with the human, not one this task silently makes.

## Out of scope

Starting other roles from the relay, a general relay admin UI, changing the mention path or `operator-start`, and replying on an arbitrary MR from a session that was not started with it.
