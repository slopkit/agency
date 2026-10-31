---
mr_iid: 84
---

# Relay session start: launch an operator conversation from the relay, with every secret it needs

Today an operator session only exists when a human mentions `@kit-operator` on an MR or runs
`operator-start` by hand. The relay can *prompt* an operator session but never *start* one, and the
sessions it does start are missing secrets the operator's own tools require. This spec adds a
relay-side start path with a picker UI (project + MR), forwards the full operator secret set on
create, and makes the started session self-sufficient: it can reply on the MR it was started from.

Source: operator request, 2026-10-24. Repo `slopkit/agency`, branch `main` at `d203b5a`.

## What exists today

- `relay/server.ts` accepts only `POST /hooks/gitlab` (plus `GET /`, `/api/state`, `/health`).
  There is no endpoint that starts a session on demand.
- `defaultPromptOperator` (`relay/server.ts:451`) prompts an existing operator session and returns
  `false` when it does not exist — "a pipeline event has no conversation id, so the relay must
  never invent one". `relay/README.md:32` documents this as "never create one".
- `operatorCreateEnv` (`src/runtime/operator-env.ts`) is the only forwarder of create-time env. It
  passes `GITLAB_TOKEN`, `KIT_MEMORY_GROUP`, `FLUE_DATABASE_URL`, the `RIG_RUNTIME_URL` /
  `RIG_RUNTIME_TOKEN` pair, `KIT_SESSION_NAME`, and `GITLAB_HOST`. It passes **no model key** and
  **no webhook token**.
- `dispatchOperatorStart` (`src/cli/operator-start.ts`) is the reference implementation: get by
  name, prompt if live, delete + create if dead, clone `slopkit/chat-stack` at `main` with the
  conversation-scoped name `agency-operator-<id>`.
- Conversation ids for the mention path are `<mrIid>-<projectId>` (`mentionConversationKey`,
  `relay/dispatch.ts`), validated by `assertConversationId`.
- The dashboard (`relay/web.ts`) is server-rendered HTML plus a 4s poll of `/api/state`. It has a
  token form but no action controls.

## What goes wrong without this

Three failures, all observed in this session's own environment:

1. **No start path.** A human who wants a fresh operator conversation must know about
   `operator-start` and run it in a checkout, or find an MR to mention on. The relay's dashboard is
   read-only.
2. **Missing model key.** The relay is deliberately configured *without* model API keys
   (`relay/README.md:190`). The operator-kit layer injects `DEEPSEEK_API_KEY` from the secret store,
   so it works for sessions the runtime starts from the image — but any create-env the relay sends
   *replaces* the layer's view of the session, and the layer's model key is not part of
   `operatorCreateEnv`. A relay-started session must not depend on the layer's secret resolution to
   talk to its model.
3. **No GitLab project target.** `mr_comment` and friends resolve the project from
   `CI_PROJECT_ID` (`src/tools/context.ts:20`), which is unset in a relay-started session. So a
   session started "about MR !12 of slopkit/agency" cannot reply on that MR — it reports
   "No merge request iid or commit SHA in context", and even with an iid it would address the wrong
   project (the empty one).

## Decisions (settled; do not re-open)

| # | Decision |
|---|----------|
| Start authority | A new `POST /api/operator/start` on the relay, authenticated by the existing relay-side bearer (`RIG_RUNTIME_TOKEN`) or a signed session cookie set by the UI. No anonymous start. |
| Who starts | Humans only. The endpoint is not reachable from a GitLab webhook and does not run on `@kit-operator` mentions. |
| Conversation id | Server-generated when absent: `<mrIid>-<projectId>` for an MR pick, `<yyyy-mm-ddThhmmss>-<projectId>` for a bare project pick. Both satisfy `assertConversationId`. A caller-supplied id wins. |
| Project + MR | The UI lists projects and MRs by calling the relay, which proxies GitLab with `RELAY_GITLAB_TOKEN`. The browser never sees a token. |
| Env | Extend `operatorCreateEnv` with the missing keys (below); the endpoint calls it, never builds env inline. |
| MR rehydration | A start with an MR sets `CI_PROJECT_ID` and `CI_MERGE_REQUEST_IID` in the create env so `mr_comment` / `mr_set_status` already work. Does **not** add a tool argument. |
| MR context | The start prompt carries the same MR block as `operatorMentionPrompt` (project, title, url, author, note), so the session knows what it is about without a re-fetch. |
| Repo | The workdir clone stays `slopkit/chat-stack` (`OPERATOR_REPO_URL_DEFAULT`), overridable by `KIT_OPERATOR_REPO_URL`. A start does not clone the picked project. |
| Restart on dead | Same as `dispatchOperatorStart`: a live session is prompted (and the UI says so); a dead one is deleted and recreated. |
| Secrets in the UI | Never. The UI shows *which* secrets the relay has configured (names only, booleans), so a missing key is visible before someone wonders why a fresh session is mute. |

## Architecture

### 1. `operatorCreateEnv` gains the missing secrets

`src/runtime/operator-env.ts` today forwards 7 names. Add:

| New input | Becomes | Why |
|---|---|---|
| `DEEPSEEK_API_KEY` | `DEEPSEEK_API_KEY` | The layer's model key is `deepseek/deepseek-chat`; without it the session cannot answer a prompt. |
| `KIT_WEBHOOK_TOKEN` (or `GITLAB_WEBHOOK_TOKEN`) | `KIT_WEBHOOK_TOKEN` | Lets the session run `ensure-webhook` and call the relay's own webhook-shaped endpoints, and it is the token the operator-kit layer already declares (unused today). |
| `BRAVE_API_KEY` | `BRAVE_API_KEY` | `web_search` returns "BRAVE_API_KEY not configured" without it (`src/tools/core/web-search.ts:53`). |
| `KIT_OPERATOR_REPO_URL` | `KIT_OPERATOR_REPO_URL` | Keeps a started session's clone target overridable the same way the CLI already honours it. |

`ANTHROPIC_API_KEY` and `OPENAI_API_KEY` follow the same rule the layer already uses: forward when
present, omit otherwise. Nothing is required to be present — the helper keeps returning
`undefined` when nothing substantial is set, and `KIT_SESSION_NAME` still does not count towards
that.

Add a companion, `operatorEnvAudit(env)`, returning `{ name, present }[]` for the keys the operator
needs. It powers the UI's readiness panel and the endpoint's warning log; it never returns values.

### 2. `POST /api/operator/start`

`relay/server.ts`, before the `/hooks/gitlab` branch:

```
POST /api/operator/start
  { projectId: string, mrIid?: number, conversationId?: string, prompt?: string }
  → 200 { action: "create" | "prompt", name, id, sessionUrl }
  → 400 bad/missing projectId, bad mrIid, bad conversationId
  → 401 no/incorrect bearer
  → 409 a live session exists with a conflicting id (include the name)
  → 502 runtime did not accept the create
```

- Auth reuses `RIG_RUNTIME_TOKEN` as a bearer header, or the UI cookie. Same value, one check, in
  `requireStartAuth(req, env)`.
- Validation: `projectId` must be a numeric GitLab project id (the relay proxies by id; the UI
  resolves paths to ids). `mrIid` is validated as a positive integer and confirmed to belong to
  `projectId` before it is used — a mismatched pair is a 400, not a session pointed at the wrong MR.
- The handler delegates to a new `startOperatorSession()` in `relay/dispatch.ts` (not `server.ts`,
  so it sits beside `createOperatorSession` and shares its helpers) rather than reimplementing
  get/prompt/delete/create. `dispatchOperatorStart` already has exactly this shape; the relay
  version adds the MR env and context, and reuses `operatorCreateEnv`.
- `RIG_RUNTIME_URL` / `RIG_RUNTIME_TOKEN` are required (`RuntimeClient.fromEnv` throws otherwise).
  A missing pair is a startup warning, not a per-request 500.

### 3. MR context and reply capability

- Create env for an MR start gains `CI_PROJECT_ID=<projectId>` and
  `CI_MERGE_REQUEST_IID=<mrIid>`. This is the minimal change that makes every existing GitLab tool
  work in a started session; `toolContextFromEnv` already prefers those names
  (`src/tools/context.ts:20`), and `mr_comment` already falls back to the commit-comment path when
  the iid is 0 (`src/tools/core/gitlab-actions.ts:63`).
- Consequence to state in the plan: `toolContextFromEnv` also reads `KIT_COMMIT_SHA`, which stays
  unset, so a project-only start can only commit-comment if a sha is supplied; the UI should say
  "start with an MR to reply on that MR" rather than pretend a project-only session can post.
- The start prompt is `buildStartPrompt(conversationId)` plus the MR block from
  `operatorMentionPrompt` when an MR is given. Extracting that block into one exported helper
  (`operatorMrContextLines`) keeps the mention and the start prompts from drifting.

### 4. UI: pick a project, pick an MR, start

Extend `relay/web.ts` (same page, new panel above Sessions):

- **Projects**: a `<select>` filled from `GET /api/operator/projects`, which proxies GitLab
  (`/projects?membership=true&per_page=100&simple=true`) with `RELAY_GITLAB_TOKEN`, and returns
  only `{ id, path, name }`. Cached for 60s in the relay to keep the poll cheap.
- **MRs**: on project change, `GET /api/operator/mrs?projectId=<id>` proxies
  `/projects/:id/merge_requests?state=opened&per_page=20` and returns
  `{ iid, title, url, author, branch, labels }`. Empty pick is the "project only" start.
- **Conversation id**: an input prefilled with the derived default; read-only unless the user
  clicks "customize".
- **Start**: a button that `POST`s `/api/operator/start` with the cookie/bearer and renders the
  outcome inline: action, session name, and a link to `${runtimeUrl}/sessions/<name>`.
- **Readiness**: `GET /api/operator/env` returns the `operatorEnvAudit` booleans; the panel lists
  each expected secret as present/missing. A missing one is a warning chip, not a blocker — the
  operator can still start and will simply report the tool that fails.
- The poll (`refresh()`) keeps its 4s cadence and adds the start result as a line in Recent events;
  the form state is not clobbered by polls.
- Accessibility and failure: the panel is a plain `<form>` and works without JS for the start
  POST except the dependent MR list; a 4xx response renders its message verbatim.

### 5. Secrets the relay must carry

`deploy.nix` gains, from Push variables: `DEEPSEEK_API_KEY`, `BRAVE_API_KEY`,
`KIT_WEBHOOK_TOKEN`, and the already-present `KIT_TOKEN_OPERATOR`, `FLUE_DATABASE_URL`,
`RIG_RUNTIME_URL`, `RIG_RUNTIME_TOKEN`. `relay/README.md`'s secrets table and its "must not receive
model API keys" sentence are updated: the relay now forwards the operator's model key, and only
the operator's. It still must not receive the other roles' model keys.

## Delivery shape

- Size: medium
- Shape: one task
- Rationale: the env helper, one endpoint, one panel, and the docs share one contract
  (`operatorCreateEnv` + `startOperatorSession`) and ship together; splitting them would put a
  start endpoint in front of a session that still cannot talk to its model.

## Acceptance criteria

- `operatorCreateEnv` forwards `DEEPSEEK_API_KEY`, `KIT_WEBHOOK_TOKEN`, `BRAVE_API_KEY` and
  `KIT_OPERATOR_REPO_URL` when present, omits them when absent, and still returns `undefined` for
  an empty env. `operatorEnvAudit` lists all nine operator secrets with presence booleans and no
  values (grep the returned object for a token to prove it).
- `POST /api/operator/start` without a bearer is 401; with a bearer and a valid project id creates
  `agency-operator-<id>` with the clone `slopkit/chat-stack`, the env above, and (with an MR)
  `CI_PROJECT_ID` + `CI_MERGE_REQUEST_IID`.
- A second start with the same conversation id prompts the live session and returns
  `action: "prompt"`; a start against a `stopped` session resumes/creates per the existing rule and
  says which in the response.
- An MR iid that does not belong to the given project is a 400 and creates nothing.
- On the dashboard: selecting a project populates MRs, Start renders the session link, and the
  readiness panel lists exactly the nine secrets.
- `relay/README.md` no longer says "never create one" for subscriptions-started sessions, and its
  secrets table matches `deploy.nix`.

## Verify

- Unit: `src/runtime/operator-env.test.ts` for the new forwards and `operatorEnvAudit`; new
  `relay/server.test.ts` cases for auth, validation, the MR/project mismatch, create vs prompt, and
  the project/MR proxy shapes (GitLab client mocked, as the existing relay tests do).
- Unit: `relay/web.test.ts` (new) renders the panel with projects, MRs and the readiness list, and
  escapes every interpolated value.
- Typecheck + existing relay and operator-env suites; `npm test` locally.
- Manual: on a review app, pick `slopkit/agency` and one open MR, start, and have the session post
  one `mr_comment` on that MR (proves `CI_PROJECT_ID`/`CI_MERGE_REQUEST_IID` reach the tools).
  Then start with a project only and confirm the session answers a prompt (proves the model key).

## Risks

- **Token surface.** Forwarding `RIG_RUNTIME_TOKEN` already gives a session full supervisor
  authority; this spec adds the model key and Brave key to the relay. That is a real widening of
  one pod's blast radius. Mitigation: forward only the operator's keys, keep the audit endpoint
  name-only, and document that the relay is now a secret holder in `relay/README.md`.
- **UI auth.** A browser cookie on the public dashboard is a weaker boundary than the webhook
  token. If the human wants start to be internal-only, put `/api/operator/*` behind Authelia
  (`sso.enable = true` is currently `false` for webhook reachability); that is a deploy decision,
  recorded here so the plan does not silently choose one.
- **Proxy load.** Two GitLab proxies on a 4s poll will hit rate limits on a large group. The 60s
  projects cache and a 25s MR cache are the intended fix; the plan should not drop them.
- **Conversation-id collisions.** `<mrIid>-<projectId>` is deliberately the same key the mention
  path uses, so a start on a mentioned MR joins that conversation. That is intended, and it means
  the UI must show the derived id before Start so nobody is surprised.

## Out of scope

- Starting other roles (developer, planner, …) from the relay.
- A general relay admin UI (log paging, session delete, status writing).
- Changing the mention path or `operator-start`.
- Replying on an arbitrary MR from one session without a start that names it.
