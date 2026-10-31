---
mr_iid: 89
---

# Relay console: one surface for a spec's execution

An agency spec becomes four epics and a dozen merge requests, and nothing shows that as one object.
The operator reads GitLab project by project, MR by MR, and works out by hand which agent is
working, which is stuck, and which is waiting for a person. This spec adds a console to kit-relay:
the inbox of things that need a human, the spec run that owns epics and tasks as one execution, and
the MR surface for conversation, diff review, and agent control.

Source: operator request, 2026-10-27. Repo `slopkit/agency`, branch `main` at `b0355d9`.

Prototype and component list: `docs/prototypes/relay-console/` (`index.html`, `inbox.html`,
`spec.html`, `task.html`, `COMPONENTS.md`). Product truth: `PRODUCT.md`.

## What exists today

- kit-relay serves four paths: `GET /health`, `GET /api/state`, `GET /` (a server-rendered
  sessions/events/logs page with a 4s poll), and `POST /hooks/gitlab` (`relay/server.ts:717-764`).
  Nothing else, and no UI action control.
- `GET /` and `GET /api/state` are **public**. `sso.enable = false` is deliberate because GitLab
  must reach the webhook (`deploy.nix:15-16`). The dashboard's client poller writes event text into
  `innerHTML` unescaped (`relay/web.ts:227-244`).
- There is no auth of any kind: no cookie, no CSRF token, no session store.
- The relay holds `RELAY_GITLAB_TOKEN` and the nine `kit-*` PATs (`deploy.nix:22-57`), and forwards
  the matching role PAT per dispatch. The README forbids model keys (`relay/README.md:191`).
- **No tree exists in GitLab.** No epics, no issue links, no parent reference in any MR
  description. `kit::spec` / `kit::epic` / `kit::task` labels carry kind only. The only structural
  edge is plan frontmatter — `parent:` and `spec:` — written by `spec_split_to_plans`
  (`src/tools/core/gitlab-actions.ts:110-118`) and **read by no production code**.
- **A plan file never records its own MR.** `mr_open_draft` creates the MR and writes nothing back
  (`src/tools/core/gitlab-actions.ts:194-290`). `applyPushSync` only updates files that already
  carry `mr_iid` (`src/sync/apply-push.ts:33-61`), so no plan file can be linked after the fact
  without guessing.
- Rounds are readable today: `countReviewTestRounds` over label events, capped at 5
  (`src/gitlab/mr-history.ts:9-49`). `status::blocked` has **no outbound edge**; `setStatusAny`
  already exists as the deliberate bypass for the state machine and the budget
  (`src/tools/core/set-status.ts:118-143`).
- Agent activity is durable in Postgres (`flue_conversation_stream_batches`, ISO timestamps per
  record) but there is no reader for display; `session_transcripts` returns aggregates and 40
  truncated excerpts and cannot read the operator, which is OpenCode behind ACP.
- `@slopkit/runtime-client` has seven methods — get, list, create, prompt, resume, delete,
  mintSessionToken. No logs, no events, no stream, no status endpoint.
- `relay-operator-session-start` is **merged as a spec, not implemented**; its endpoint lives on an
  unmerged branch.

## What goes wrong without this

1. **Triage is a tour of GitLab.** Finding the four MRs that need a human means opening five
   projects, reading labels, and reconstructing rounds by hand from the label history.
2. **The spec is not an object.** A spec's epics and tasks are unrelated MRs. Nothing counts them,
   nothing shows which phase the run is in, and nothing says what happens next.
3. **Blocked is terminal.** The state machine has no exit, so a task at 5/5 sits until someone
   notices and edits labels in GitLab. That is the exact failure the console exists to remove.
4. **The wake is invisible.** A relay wake that produces no text posts nothing, and the pod logs
   are the only evidence.

## Decisions (settled; do not re-open)

| # | Decision |
|---|---|
| Surface | The console is the single point of interaction for agency work. GitLab is the backend and the escape hatch. |
| Mode | Operate. Dense, dark, restrained color; lime for current selection and actions only. |
| Client | SPA in `relay/ui/`, served by the relay as native ES modules with no bundler, JSON and SSE on the same origin. |
| Identity | GitLab OAuth as the signed-in user. Writes post as them. Orchestration uses the relay's runtime credentials. |
| Visibility | Anyone may sign in; what they see comes from their own GitLab permissions. No shared read token, no anonymous view. |
| Authority | Comment at Reporter, agent actions at Developer, forcing a status at Maintainer. |
| Object | The spec run is project + spec slug. It outlives its MR, because the spec MR merges before the tree exists. |
| Home | Cross-project inbox of needs-you, in flight, quiet. |
| Tree | The plan→MR edge is written at creation (`mr_iid` in plan frontmatter) and backfilled once for existing plans. |
| Activity | Summary-first: round ledger, last-turn excerpt, session status. Full conversation opens in Rig with a minted scoped token. |
| Diff | Unified diff, text files, line comments, approve and request-changes. No side-by-side, images, blame, or conflicts. |
| New spec | Start an operator session with the `spec-grilling` template prompt and open its session in a new window. No chat in the console. |
| Threads | One operator session per grill. |
| Notifications | Web Push for needs-you only; merges arrive as one batched run summary. |
| Routing | The console owns `/`; the old dashboard moves to `/debug`; `/health` and `POST /hooks/gitlab` stay public. |
| v1 scope | Browse, comment, status, activity preview, start/stop sessions, diff review. No spec authoring. |

## Architecture

### 1. Auth, sessions, and the route gate

- A GitLab OAuth application on `gitlab.techtailors.net`, authorization code with PKCE, scope `api`
  plus `read_user`. New routes: `GET /auth/login`, `GET /auth/callback`, `POST /auth/logout`.
- The session is a random 32-byte id in an `HttpOnly; Secure; SameSite=Lax` cookie. The record is
  server-side in Postgres, never in the cookie: `kit_console_sessions(id_hash, gitlab_user_id,
  username, access_token_enc, refresh_token_enc, access_expires_at, created_at, last_seen_at)`.
  Tokens are encrypted with `KIT_CONSOLE_SECRET` (32 bytes, from Push variables) and never logged.
- `requireSession(req)` gates `/`, `/debug`, and every `/api/*` route. Unauthenticated `/` renders
  the login screen, not a 401 body; `/api/*` returns 401 JSON.
- Mutating requests take `sameSite=Lax` plus an `Origin` check against `RELAY_PUBLIC_ORIGIN`, and
  are rejected when both are absent.
- Tokens refresh on expiry; a failed refresh clears the session and returns the login screen.
- `deploy.nix` gains the OAuth client id and secret, `KIT_CONSOLE_SECRET`, and
  `RELAY_PUBLIC_ORIGIN`. The Postgres table lives in the same DSN the relay already reads
  (`FLUE_DATABASE_URL`): `postgres.enable` and `storage.enable` stay false.
- **Origin is per environment.** `deploy.nix` computes `RELAY_PUBLIC_ORIGIN` from Push's
  `preview`/`previewName` (`https://<previewName>.slopkit.dev`), and `RELAY_ALLOWED_ORIGINS`
  (`https://kit-relay-rev-*.slopkit.dev`) lets one image serve any review app. The handler trusts a
  request's forwarded host only when it matches that allowlist, so sign-in cannot be turned into an
  open redirect with a forged `Host` header.
- A review app therefore needs its own callback registered on the GitLab application
  (`https://kit-relay-rev-<branch-slug>.slopkit.dev/auth/callback`). GitLab accepts several redirect
  URIs, one per line. This is the one manual step a review app costs; a stable per-branch preview
  domain or a callback handoff would remove it and is left as an open question.

Consequence to state in the plan: `/` is no longer public. This satisfies one acceptance item of
`relay-and-token-hardening` ("`GET /` and `GET /api/state` are not world-readable"); that epic keeps
its remaining items and its scope must be edited rather than silently closed.

### 2. Per-user reads

- `relay/console/gitlab.ts` builds a `GitLabClient` per request from the session's access token. No
  console read uses `RELAY_GITLAB_TOKEN`.
- Projects come from `GET /projects?membership=true&min_access_level=10&per_page=100`, cached per
  session for 60s. A user with none gets the empty state.
- Caches are keyed by session id and dropped on logout. There is no shared cache and no cache of
  another user's data.
- GitLab rate limits therefore apply per person, which is the correct blast radius, and the plan
  must keep the 60s project cache and a 20s MR cache to avoid two calls per row on every load.

### 3. The tree edge (pre-work, agency side)

`mr_open_draft` gains one step, after the MR is created:

1. Create the MR as today, with the plan file on its branch.
2. Read the new iid from the response.
3. Commit `mr_iid: <iid>` into the plan frontmatter on the same branch, message
   `plan: link <slug> to !<iid>`.

`mr_iid` is already a recognized field (`applyPushSync` reads it, `src/sync/apply-push.ts:44-57`), so
this makes the file linkable by the path the sync already uses instead of adding a concept.

**Why not an MR description marker.** `applyPushSync` sends `PUT /merge_requests/:iid` with
`{ description: <file body after frontmatter>, title }` for every tracked file that carries `mr_iid`
or `gitlab_iid` (`src/sync/apply-push.ts:25-58`). The body has no marker in it, so the first push
after the marker appeared would delete it. The description is a projection of the file, not a place
to store state.

**The consequence T2 must also handle.** Today no plan file carries `mr_iid`, so every file lands in
`skipped` (`apply-push.ts:58`) and the description path is effectively dormant. Writing the field
turns it on for every plan:

- each push rewrites every plan MR's description, which is 35+ PUTs after the backfill;
- any description written by an agent or a human on a plan MR is replaced by the plan body on the
  next push.

The projection is accepted — the plan file is the source of truth and the console renders it — but
T2 adds a guard so it is not blind: `applyPushSync` skips a file whose remote description already
equals the body. That is one GET instead of one PUT, keeps no-op edits out of the MR audit trail,
and still lets a genuine plan edit reach the MR.

Backfill: `npm run link:plans` (`scripts/link-plan-mrs.ts`) walks `.slopkit/plans/**/plan.md` and
`.slopkit/specs/*/SPEC.md`, queries the MRs on each candidate branch (`plan/epic/<slug>`,
`plan/<slug>`, `spec/<slug>` and the agent-chosen alternates), confirms the title, and writes
`mr_iid`. Dry run is the default; `--apply` writes. The write is a single inserted line, not a YAML
rewrite, because a round trip re-quotes `status::draft` on every plan and buries the backfill in
noise. It prints one line per plan and closes with `linked=N branch_only=N unchanged=N unmatched=N
ambiguous=N failed=N`, and it exits 1 when anything is unmatched, ambiguous, or a lookup failed, so
a CI run cannot look green with orphans in it.

Title comparison ignores `Draft:`/`WIP:` and a kind prefix (`epic:`, `task:`, `spec:`) that repeats
what the plan already knows. A branch with two MRs is ambiguous and gets nothing. An unmatched plan
stays unmatched; the console renders it as a plain row with no status rather than pretending.

The console reads plan files with the user's token: default branch for merged plans, the MR's source
branch for open ones.

### 4. Surfaces

- **Inbox** — three bands: needs-you (blocked at cap, agent asked a question, silent wake,
  `kit::docs` at ready-for-review), in flight (live session plus the last tool call), quiet. Each
  card names project, spec, why-it-is-you, and what happens if you do nothing.
- **Spec run** — header from `SPEC.md` and the spec MR, summary strip, one progress segment per
  task, and three views over the same data: run sheet (default), lanes, activity feed. Each task row
  carries phase, MR id, round pips, owning agent with its last action, and one explicit next action.
- **Task** — conversation with system notes rendered as machine lines, reply composer, status
  actions, diff tab, activity tab. A blocked MR leads with the budget banner and three exits
  (changes-requested, in-progress, re-plan).
- **Sessions** — live sessions with name, project, MR, role, age, and the three actions.
- **New spec** — a sheet naming the project, the derived conversation id, and the template; the
  button starts the session and opens it in a new window. No chat surface in v1.

Component inventory and states: `docs/prototypes/relay-console/COMPONENTS.md`.

### 5. Status actions

`mr_set_status` semantics are the server's: the console exposes only transitions the state machine
allows (`src/gitlab/status-machine.ts:26-111`), plus two human escapes:

- **Leave blocked** (`blocked → changes-requested | in-progress`) at Developer, because no agent
  can.
- **Force any status** at Maintainer, calling the `setStatusAny` bypass (`src/tools/core/set-status.ts:118-143`)
  and posting a note that names the human and the override.

Round counting stays server-side (`countReviewTestRounds`). The console never recomputes a round
from notes.

### 6. Diff review

- Read: `GET /projects/:id/merge_requests/:iid/changes`, rendered as a unified diff with a file
  list and change bars. Text files only; binary files render as a row with a link to GitLab.
- Comment: line-anchored discussions through the DiffNote API. Threads render inline; resolution is
  out of scope for v1.
- Decision: approve and request-changes call the same endpoints the `gitlab_approve` /
  `gitlab_request_changes` side effects already use (`src/tools/context.ts:62-71`).

### 7. Activity and the Rig link

- Round ledger: `getLabelEvents` per MR, summarised per round (who asked, who changed, what the
  objection was).
- Last turn: a new read over `flue_conversation_stream_batches` that returns the last
  `assistant_text_delta` plus tool-call count and elapsed time for a path. This is a display query,
  not `session_transcripts` — that reader returns aggregates and has no timestamps.
- Operator sessions have no Flue stream. The console shows status and the link, and says so rather
  than showing an empty panel.
- Deep link: `POST /api/sessions/:name/link` mints a short-lived, session-scoped token
  (`mintSessionToken`, 15 minutes, one session) and returns the runtime URL. Whether the Rig UI
  accepts a token in the URL is unverified from this repo. If it does not, **the fix is an MR in
  `slopkit/rig`** so a minted session token works as a URL parameter, not a second auth path here.
  Until that MR lands, the console opens the session page and asks for a one-time paste, which is
  the state the dashboard is in today (`relay/web.ts:185-191`), and the button says so.

### 8. New spec: the `spec-grilling` skill

- `src/skills/spec-grilling/SKILL.md` — the interview workflow: ask one round of questions at a
  time, settle decisions before implementation, write the spec only when the frontier is empty,
  then propose the draft `kit::spec` MR and wait for a human to confirm before opening it.
- Mounted on the operator layer next to `unslop`. The start prompt names the skill and the project,
  and does not repeat its contents.
- `POST /api/projects/:id/spec-sessions` starts a session with conversation id
  `<yyyy-mm-ddThhmmss>-<projectId>` (the id shape the operator-start spec already defines), the
  template prompt, and the operator create env. The response carries the session name and URL; the
  browser opens it in a new tab.
- This reuses the unmerged `relay-operator-session-start` endpoint rather than adding a second start
  path. If that branch cannot land first, this spec carries the endpoint and that spec is closed.

### 9. Push

- `kit_console_push(endpoint, p256dh, auth, session_id, user_id, created_at)` in the same DSN;
  VAPID keys from secrets; a service worker in the built bundle.
- Triggers: blocked at the cap, an agent question, a silent wake, `kit::docs` awaiting a human. A
  merge never pushes on its own; merges are collected into one "run finished" summary per project
  per day.
- A push body carries the project, the MR iid, and the reason — never a title or a note excerpt,
  because the device is not an authorization boundary. Tapping it opens the console, where the
  session is checked again.
- The relay's own sweep uses `RELAY_GITLAB_TOKEN`, since it is a system sweep, not a person's read.

### 10. Frontend

- `relay/ui/` — `index.html`, `app.js` (one native ES module), `styles.css`, two self-hosted font
  files. No bundler, no framework, no build step: the console is small enough that a toolchain would
  cost more than it saves, and the relay image stays a single stage that runs on Node's type
  stripping.
- The static handler keeps an allowlist of the five files it serves, so there is no path traversal
  and no directory listing. HTML is `no-cache`; assets are `max-age=300`.
- `relay/Dockerfile` copies `relay/server.ts`, `relay/console/`, and `relay/ui/` by name. A new relay
  module needs its directory listed there or the image ships a missing import.
- SSE is not in v1: the shell refreshes on a 30s timer and on tab focus (`visibilitychange`), which
  is enough for a triage surface whose data changes on human and agent turns, not per second. A
  later task adds `/api/events` with the same contract and drops the timer.

## Delivery shape

- **Size: large.**
- **Shape: epic plus eight tasks.** The tasks share one contract (session, per-user GitLab, one
  component vocabulary), but each ships something usable alone.

| Task | Scope | Depends on |
|---|---|---|
| T1 `relay-console-auth` | OAuth, session store, route gate, `/debug` move, login screen | — |
| T2 `relay-console-tree-edge` | `mr_open_draft` writes `mr_iid`, description sync guard, backfill script, report | — |
| T3 `relay-console-shell` | Static serving, shell, nav, login screen, refresh loop | T1 |
| T4 `relay-console-inbox` | Needs-you / in-flight / quiet, project filter, start-a-spec sheet | T3 |
| T5 `relay-console-spec-run` | Run sheet, lanes, activity, progress rail, spec list | T2, T4 |
| T6 `relay-console-task` | Conversation, composer, status actions with both escapes, session actions | T5 |
| T7 `relay-console-diff` | Unified diff, line comments, approve / request changes | T6 |
| T8 `relay-console-activity-push` | Round ledger, last-turn reader, Rig link, push, PWA | T6 |

T1 and T2 can run in parallel and are the only two that do not need the SPA.

## Acceptance criteria

- `GET /` without a session renders the login screen; `GET /api/state` returns 401; `GET /debug`
  returns 401; `GET /health` and `POST /hooks/gitlab` are unchanged and public.
- Signing in through GitLab produces a session record whose stored tokens are ciphertext, and the
  plaintext token appears in no log line and no API response (grep the response bodies).
- Two users with different project access see different project lists, and user B cannot fetch
  user A's project by id (403 from GitLab propagates as 403, not 200 with empty data).
- Agent actions return 403 for a Reporter and succeed for a Developer; forcing a status returns 403
  for a Developer and succeeds for a Maintainer, with a note naming the override.
- `mr_open_draft` writes `mr_iid` into the plan file, the file's MR and the field agree in a fresh
  split, and `link-plan-mrs` reports every matched and unmatched plan file.
- After the backfill, a push with no plan edits issues no `PUT /merge_requests` for any plan MR; a
  push that does edit one uploads exactly that description.
- A push after the backfill does not erase a `mr_iid` the backfill wrote, and re-running the script
  is a no-op.
- The spec run page renders `operator-agent` from real data: 4 epics, 9 tasks, the correct merged
  count, and one row whose blocked state matches the MR's labels.
- A blocked MR shows the budget banner; "leave blocked" moves it to changes-requested and the
  developer is dispatched by the relay.
- A diff note posted from the console appears on the MR as the signed-in user, and approving from
  the console shows as their approval in GitLab.
- `/api/sessions/:name/link` returns a token that opens the session read-only, expires in 15
  minutes, and is scoped to one session.
- "New spec" starts a session whose first turn names the `spec-grilling` skill and the project, and
  opens it in a new window.
- A push arrives for a blocked MR and contains no MR title and no note text.

## Verify

- Unit: session store (hash, expiry, refresh, revoke), `requireSession` on every route, per-user
  client construction, authority checks at each role boundary, `mr_open_draft` write-back,
  `link-plan-mrs` on fixtures with matched and unmatched trees.
- Integration: sign in with a fixture token, load the inbox against a project with one blocked,
  one review, and one merged MR, and assert the bands; post a comment and read it back through
  GitLab; start a spec session and assert the prompt and conversation id.
- UI: the built bundle loads with no console errors, SSE reconnects after a forced disconnect, and
  the inbox renders under 390px without horizontal scroll.
- Manual: on a review app, complete one real unblock and one real line comment as yourself, then
  confirm both appear in GitLab under your name.

## Risks

- **Token surface.** The relay now holds OAuth client secrets, a session encryption key, VAPID keys,
  and per-user refresh tokens. It already held every role PAT and the runtime token. Mitigation:
  tokens stay server-side and encrypted, the audit endpoint reports names only, and a failed
  refresh revokes rather than retries.
- **Per-user rate limits.** A sweep across six projects with a person's token is slower than with a
  group token, and a heavy project can exhaust a user's limit. Mitigation: the project and MR caches
  above, and an SSE stream instead of polling.
- **Backfill ambiguity.** Matching by branch name will miss plans whose branch an agent renamed.
  That is why the script reports unmatched files instead of guessing; those rows render as unlinked.
- **Rig deep links.** Whether the Rig UI accepts a minted token in a URL is unverified. The plan
  spikes it first and, failing that, opens an MR in `slopkit/rig` to accept the parameter. The
  temporary state is the paste prompt the dashboard already has; it is never a second auth path in
  the console.
- **One replica, 128Mi.** SSE connections and a Vite bundle do not change the fact that this pod is
  a single replica with a small memory ceiling. The plan must keep per-connection state small and
  must not stream transcripts through it.
- **`/` stops being public.** The hardening epic's scope changes. Land the note with this work so
  nobody closes that epic by accident.

## Out of scope

- Chat inside the console. A grill runs in the Rig window.
- Spec authoring, plan editing, and the scaffolder's split.
- File browsing, blame, search across code, merge conflict resolution, image diffs, thread
  resolution.
- Starting roles other than the operator.
- Multi-replica relay, durable relay event history, or log paging.
- Role management and identity provisioning.
