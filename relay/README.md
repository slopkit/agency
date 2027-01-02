# SlopKit webhook acceptor

GitLab webhooks hit this HTTP service. It creates or prompts named Rig
sessions. An issue change from a human or a `bot-*` role starts a
`kit:sync-webhook` pipeline; one from an access-token bot starts nothing, so a
job's own bookkeeping cannot start `main`. Issue notes follow the note rule
below: a human's note starts a sync, and a bot's or a `bot-*` role's note does
not.

```text
GitLab webhook
  → kit-relay acceptor
      → Rig runtime (named sessions, Flue)
```

| Piece | Role |
|--------|------|
| **Acceptor** (`kit-relay`) | Validate webhooks, ignore bots/`bot-*`, resolve roles, call Rig. No Flue, no Nix. |
| **Runtime** | Named sessions `agency-{projectId}-{mrIid}-{role}`. Image `repo.slopkit.dev/agency-<role>:latest`. Clone the MR branch. Run Flue. |

No `next::` labels and no agent MR pipelines. Bot / `bot-*` note authors are
ignored so `mr_comment` does not loop.

Dispatch: MR **kit/status** labels, optional `@bot-*` mentions, and the previous
note’s agent when that differs from state.

| Event | Acceptor action |
|--------|-----------------|
| Issues written by a human or a `bot-*` role | Project pipeline for `kit:sync-webhook` |
| Issue notes written by a human | Project pipeline for `kit:sync-webhook` |
| Issues written by an access-token bot (`group_<n>_bot_…` / `project_<n>_bot…`) | Nothing: no pipeline, so nightly bookkeeping cannot start `main` |
| Issue notes written by a bot or a `bot-*` role | Nothing: no pipeline, so `mr_comment` cannot loop |
| MR notes / kit/status changes | Preflight, then create or prompt the role session |
| MR note written by the operator naming `@bot-<role>` | Dispatch the named roles (mentions only, never the operator itself); no label write, no `human::question` clear |
| MR note naming `@bot-indexer` | Create or prompt `agency-indexer-<conversationId>`, a conversation-scoped session: the indexer checks the claim against the code and answers with `glab mr note` |
| MR opened by a human with a `kit::*` kind | Add `status::draft` if absent (that write dispatches), else wake the state role |
| Human reply on an MR with `human::question` | Clear the label, then dispatch the role that was waiting |
| `human::question` removed by a human | Wake the state role: the question was answered |
| `kit::spec` / `kit::epic` merge | Prompt the warm scaffolder session (`split` / `epic-split`); do not wipe |
| Other default-branch merge | Wipe the MR's other sessions; nothing runs for the merged MR, because the documentation step already happened on the branch |
| Any MR merge | Also wake the planner of any waiting `status::draft` task whose plan's `blocked_by` header lists the merged MR and every other listed blocker is now merged, naming the merged MR. The planner is woken once even when its newest post is its waiting comment; a task with another blocker open, closed without merging or unreadable is skipped, and a failed list or read is logged without failing the merge |
| `status::testing-done` | Wake the documenter with the in-MR docs-step prompt |
| `status::documented` | Wake the reviewer with the docs-review prompt, in the session that reviewed the code |
| `kit::docs` merge | Wipe the MR's sessions only; the merge then runs the dependency scan |
| MR close | Wipe sessions named `agency-{projectId}-{mrIid}-*`. A close that leaves the MR unmerged also wakes the planner of any waiting `status::draft` task whose plan's `blocked_by` header lists the closed MR, naming it and asking for re-evaluation of the order — even while another listed blocker stays open; a merged-state close event wakes nobody through this path |
| MR reopen | Cold-start marker for the next wake |
| MR pipeline failed / green | Wake the kind's green owner — the developer, the janitor on a `kit::refactor`, the guardian on a `kit::protector` — for any waiting state but `draft` and `blocked`, and the documenter on a `kit::docs` MR the merge gate would accept: fix a red pipeline; merge a green one when the gate accepts it (a `kit::protector` without `kit::spec` is the developer's to merge). The wake reaches the role even after its own note — "merging once the pipeline is green" is not a reason to swallow the result — and three consecutive failures switch to one "ask a human" wake. A `failed` pipeline with no failed job (a verdict check on a green run) is not CI-failed: it wakes nobody and does not count toward that cap |
| Pipeline / matched MR (operator subscription) | Prompt the operator session that owns the matching subscription; a subscription never creates one |
| Start panel (`POST /api/operator/start`) | Create or prompt `agency-operator-<conversationId>` for a project, optionally with one of its MRs |

If Rig is down, the acceptor returns 5xx so GitLab retries the webhook.

Without the acceptor, MR comments and label-only status changes never wake agents.

### Operator dispatch

The bot drop has exactly one exception: a note from the operator's own GitLab user. The relay
compares the webhook `user.id` against the id behind `KIT_TOKEN_OPERATOR`, read once from `/user`
per token value and cached for the process (`src/relay/operator-identity.ts`). An unset token, a
failed read (not cached, so the next note retries), or a mismatched id drops the note as before. The
note dispatches only the roles it names, carries `requestedByOperator` so the preflight
already-posted latch does not skip an explicit retry, and is logged as `actor=operator` and recorded
as `reason=operator_note`. The rule and its reasoning are in `README.md` § Operator dispatch.

## Wakes and the chat lane

Every wake the relay dispatches is delivered as a **chat-shaped turn** in the
Rig UI's primary chat lane — a human note, a `status::*` transition, a merge-time
split, the documentation step. No wake waits on Flue's signal classification to
appear, and none of them is hidden.

The rendering path (read from the pinned `slopkit/rig`) is:

1. `makeTrigger` POSTs the payload to
   `/v1/agents/<agent>/webhooks/gitlab-agency/work`, with `x-gitlab-event: work`.
2. The runtime's trigger route renders `triggers/prompts/<name>.md` (the agency
   layer's `prompts/work.md` = `{{{payload.message}}}`) for the turn **prompt**,
   and deep-merges the entire payload into the session context
   (`context_overrides_from_payload` → `context.json`).
3. The warm Flue session service posts `{ prompt, context }` to
   `@flue/runtime`'s `agent.dispatch()`. `dispatch()` writes a durable
   **`user_message`** record, which Flue projects as
   `{ role: "user", purpose: "user", display: "visible" }` — the primary chat
   lane — and renders it as a `user_message_chunk`.

The prompt **key** is `message`; the *shape* (user turn, not signal) is chosen by
`agent.dispatch()`, not by a payload key. A payload key the runtime ignored would
be a silent no-op, which is why `relay/dispatch.test.ts` and
`relay/server.test.ts` pin the delivered payload per mode.

### Origin and expectation

Two payload fields say what a wake is, so a presenter or projection never has to
guess from the prompt text:

| Field | Meaning |
|--------|---------|
| `wakeOrigin` | Who sent it — mirrors the `mode` on the wire (`agent`, `split`, `epic-split`, `wipe`); `agent` is the default |
| `wakeExpectsReply` | Whether this wake owes the MR a visible reply |

Origin and expectation are different axes: a human note and a documentation-step
wake are both dispatched wakes, and both reply on the MR in front of them. Split /
epic-split fan-outs point at other MRs, and the wipe never prompts at all.
Both fields ride the payload → `context.json`, so a lane that wants the old
compact "activity" rendering can read them without re-deriving the wake.

`noteId` is always on the payload too — `null` when no comment carried the wake.
The merge into `context.json` is deep, so an omitted key would leave a previous
wake's note id in place, and a label wake would mark the last mention's comment
instead of the MR. `src/relay/wake-markers.ts` reads it for the three markers
(👀 `eyes` at run start, ✅ `white_check_mark` at run end, ❌ `x` from the relay
when no run was reached).

### Wake markers

A comment naming `@bot-<role>` collects 👀 and ✅ from that role's run, cast with
that role's own PAT; a wake with no comment collects the same pair on the MR, and
the relay casts ❌ on the same surface only when the wake never reached a run. A
comment marks itself whatever woke the role — a mention, the MR's state label, or
the previous note's author — because every note wake carries that comment's id;
what moves the marker to the MR is the absence of a comment, not the absence of a
mention.

The invariant is exclusivity: per wake a reader sees ❌ or the 👀/✅ pair, never
both, which is why the silent-wake and still-working paths keep their note and
cast no marker. Awards are per user, name and target, so a repeated or retried
wake leaves one of each; the caster reads the target's awards first, scoped to the
role's own `bot-<role>` identity — another role's ✅, or a person's, says nothing
about this role's wake — and never replaces a ✅ with 👀.

### How a presenter tells the two apart

`src/relay/turn-lane.ts` is the one place that decision lives (`turnLane`,
`formatTurnLine` in `src/relay/turn-lane.ts`), so the next presenter does not
re-derive it from the prompt text: a human note is chat, a `split` /
`epic-split` wake is **activity** — visible, labelled with its
origin, but not pretending to be somebody's question.

Only the test imports it today. It is exported from the package as
`@slopkit/agency/relay/turn-lane` for a presenter outside this tree.

There is **no production CLI presenter in this repo** to hook: `flue run` appears
only in `README.md` and old design docs, and `flue-agent-server` hands its stream
to `@flue/runtime`'s own projector. That is why the rule ships as a tested helper
instead of a patch to a presenter that does not exist.

### Origin in the transcript projection

The steward's `session_transcripts` digest reports each turn's origin, so a
mechanical wake no longer reads as a person asking a question. The marker is
durable and not text-derived: Flue namespaces a turn's input entry by its
delivery kind (`submissionEntryId(kind, id)`), so a relay wake arrives as
`entry_dispatch_<submissionId>` and a turn typed into the runtime UI as
`entry_direct_<submissionId>`. The excerpt query joins a turn's assistant rows to
its input entry on `submissionId` and reports `human` / `wake`.

- An excerpt from a matching turn renders as `assistant_text_delta: hi [origin: wake]`.
- A stream written before the marker existed (or whose input row was pruned)
  reports `unknown` and renders exactly as it did before — the `LEFT JOIN` keeps
  the excerpt, and absence never hides it.

### When a wake goes silent

A wake that expects a visible reply leaves **exactly one** MR note naming the
role and the reason. Three things can leave it silent, and all three post:

1. **The dispatch failed** — `triggerWork` threw, or the create/prompt path
   threw (`Dispatch to <role> failed: <reason>`).
2. **The session never became ready** — the background create-ready timeout
   fires while the session is still `creating`.
3. **The runtime accepted the wake and it stayed silent twice** — the detector
   below: an empty stream, no working session, then one retry that also stayed
   empty or met a provider refusal.

Two of those can run for one wake (the throw path and the background timeout),
so the note is gated **at most once per wake** — never at most once per
`(MR, role, mode, reason)`. The key is
`projectId:mrIid:role:mode:reason:<wake discriminator>`, where the discriminator
is the note id when the wake came from one, else the dispatch timestamp it was
stamped with. Without that last component the first silent wake on an MR would
suppress every later one, since `reason` is a small fixed set.

Which wakes expect a reply (`shouldNotifyMissingReply`, `src/relay/wake-delivery.ts`):

| Wake | `wakeExpectsReply` | Refused-wake note |
|------|--------------------|-------------------|
| Human note, `status::*` transition, MR opened (`mode=agent`) | true | yes |
| `kit::spec` / `kit::epic` merge (`mode=split` / `epic-split`) | false | yes, on the MR the merge came from: a refused split leaves no plan behind, and the merged MR is where a reader looks |
| Documentation step (`status::testing-done` / `status::documented`) | true | yes, it works on this MR |
| MR close / `kit::docs` merge (wipe) | false | no, a wipe never prompts |
| Steward / operator / indexer mention | false | no, those are conversation-scoped |

Owning a reply and owning a note are two facts, so they are two predicates. The
table's last column is `notesRefusedDispatch`: every reply-expecting wake, plus
the merge-time fan-out once it has an MR to write to. Silent wakes keep the
stricter `shouldNotifyMissingReply`, so a split that was **delivered** and then
stayed quiet still writes nothing — only a split that reached no run does.

The note body is built by `dispatchFailureNote(role, detail)` and its detail
passes `redactToken` like the ❌ marker does, because the sentence now lands on
two more wake kinds and a trigger error must not carry a credential onto an MR.
The nightly `stalled-merges` report reads the same sentence back through
`isDispatchFailureNote` (head and role, not the runtime's detail) and refuses to
count it as work by the role it names.

#### While the runtime is away

A runtime rollout answers `503` for one to two minutes: the runtime drains and asks the sender to
deliver again. `relay/runtime-wait.ts` does that. An answer that means the runtime never took the
wake (`503`, `521`-`523`, or no server to connect to) is sent again up to five times over 3:20 to
6:40, the waits the daily lanes use, and the note goes out only when the last try fails too; it says
how often the relay tried.

- `500`, `502`, `504`, `520` and `524` keep the short budget of three tries in 25 seconds. The
  runtime may have taken the wake before the answer was lost, so every further try risks running the
  role twice.
- A conversation role (steward, operator, indexer) waits on its session lookup only. Its prompt is
  answered when the whole turn ends, so a prompt that an outage cuts off is never sent again.
- The forge read that names the clone waits like the preflight read does, up to ten minutes.
- The tries are counted per wake, so an outage interrupted by other errors does not start the waits
  anew.
- The waits live in the relay's memory. When the relay is told to stop, it first waits for its
  dispatches (see *When the relay restarts* below); at the bound it ends the waits for the runtime
  and for the clone read, starts no new one, and posts the failure note of every such wake that owes
  one.
- **Known gap:** a wake is not checked again before a late try. A merge request merged or closed
  during the outage can still get one session for it; the role finds the merge request closed and
  stops.

#### When the relay restarts

The webhook is answered before the dispatch, so once GitLab has its `204` it will not deliver the
event again. A deploy that replaced the pod mid-dispatch used to lose the wake with no note and no
session (rig!282 waited 17 h). Two things now keep it:

- **Drain.** On `SIGTERM` the relay answers new hooks and re-drive requests `503`, so GitLab or the
  nightly report sends them again, to the new pod. It waits for the dispatches already in flight for
  up to 300 s (`relay/shutdown.ts`), then ends the runtime waits still open so their failure notes
  post, gives those 15 s, and exits. `kit-relay` and `kit-relay-cloud` have a 330 s grace period
  for it (`deploy.nix`, `deploy-cloud.nix`).
- **Record and resend.** With a database, every event that reaches the agent stage gets a row in
  `relay_dispatch_intent` before its dispatch starts: the webhook body (it carries no credential),
  the event header and which handler took it. The row is finished with the outcome when the dispatch
  settles: dispatched, ignored, skipped by the preflight, or failed with its note. Six minutes after
  a relay starts, when the pod it replaced has finished draining, it claims every unfinished row of
  another process between one minute and 24 hours old and sends each once through the ordinary
  dispatch path of the same handler, a stored connection's included, so the preflight still decides
  whether the wake is wanted. A claimed row is never claimed again. Finished rows are swept after
  seven days. The table takes two more connections from the relay's Postgres budget.

A wake older than a day, or one lost with no database, is the nightly `stalled-merges` report's: it
reads every enrolled project and asks the relay for the wake again.

#### The silent-wake detector

The relay's `RuntimeApi` speaks Rig sessions only (`getByName` / `list` /
`create` / `prompt` / `delete` / `trigger`) — it cannot see that a wake it
handed to the runtime produced nothing. So after a successful trigger the relay
watches the conversation's durable Flue stream through `DispatchDeps.transcripts`
and, when the window closes empty, asks the runtime what the session is doing.

- **Where.** `agents/<role>/<conversationId>` — the path Flue's `agentStreamPath`
  writes, and the same join `src/tools/core/session-transcripts.ts` owns
  (`streamEntriesSince`, shared, not copied).
- **What counts as activity.** An `assistant_text_delta` **or** a `tool_outcome`
  inside the window — the two entry types the steward's digest already treats as
  a turn's work. A text-only window called a working session silent, because a
  session whose first two minutes are tool calls writes no text.
- **Window.** `SILENT_WAKE_WINDOW_MS` (120s), polled every 5s. Long enough for a
  cold session's first model call to start streaming, short enough that the
  verdict still lands while the MR is being worked.
- **The second look.** An empty stream is not a dead session: one long tool call
  writes nothing until it returns. At the deadline the relay reads the session.
  `running` and `creating` mean the turn is in flight, so the wake is *in
  progress*: no note, no retry. A `creating` session that has outlived the
  create-ready budget (`CREATE_READY_TIMEOUT_MS`, the window the conversation
  recover path in `relay/session-lifecycle.ts` uses) is not in flight but
  stuck, so that wake is *silent*. `idle` means the turn ended with no visible
  entry and any other status means the session is gone, so the wake is *silent*
  too (`isWorkingStatus` in `src/runtime/session.ts` — live minus `idle`).
- **One retry, never a loop.** A silent wake is re-sent once through the
  transport that carried it, with the same prompt, session name and conversation
  id. An existing session is woken in place (prompted when idle, resumed when
  parked) because the trigger route answers a duplicate session name by deleting
  and recreating it, which would throw away the transcript the deadline just
  read. A prompt the provider refuses is handled by kind: a provider that is not
  configured or a session whose filesystem is gone deletes that named session
  and triggers a fresh one with the same wake, once, and the next window starts
  when the replacement landed; an insufficient-balance refusal touches no
  session and posts the note at once as `provider refused: insufficient
  balance`. Any other refusal keeps the could-not-be-sent path. A prompt or
  trigger retry's own window is stamped when the retry starts (or when a
  replacement landed), and the note is written only if that second window is
  silent too; it names the window, the conversation and what the retry came back
  with.
  **A finished merge request ends the retry.** A merge or close wipes the
  sessions, so its last wake can look silent up to a window later. When the
  session is gone, the retry reads the merge request first: merged or closed now
  and open when the wake was sent means nothing is sent, no second window opens
  and no note is posted. A wake that was sent on a merge request already merged
  or closed (a mention) is sent again, and so is one whose merge request cannot
  be read. A merge that lands between that read and the create can still leave
  one session behind. The same retry is also the one place the relay
  prompts a `creating` session, and only after that create has outlived its ready
  budget: the create is presumed dead, so the prompt either queues behind a
  create that unexpectedly lands — delivering the wake twice — or is rejected and
  reported as "could not be re-sent". Both beat telling the MR nothing, and the
  create paths keep their own rule of never prompting a create inside its budget.
- **Scope.** Only reply-expecting wakes: a split / epic-split wake,
  a wipe, and the conversation-scoped mentions are never checked.
- **Failure is not silence.** A stream read or a session read that fails (no
  DSN, query error, runtime blip) stands down and logs it. Only a stream that
  exists and stayed empty *and* a session that is provably not working posts a
  note. `FLUE_DATABASE_URL` must be set on the relay for the detector to run at
  all; unset turns it off rather than fabricating a note.
- **At most once.** The check shares the failure-note key, so a wake whose
  dispatch already posted cannot post a second note, and neither can its retry.

## The MR description indexes its sessions

Every wake that resolves an MR-named session — `agency-<projectId>-<mrIid>-<role>`
— adds one line to that MR's description: the role, the session name in
backticks, and a link to `RIG_RUNTIME_URL/sessions/<name>`. A skipped wake and a
wipe add nothing, and a failed dispatch gains no line because the write happens
after the outcome is known. With no `RIG_RUNTIME_URL` the line names the role and
the session and carries no link rather than a guessed one.

The lines live in a third marker block, `<!-- kit:sessions -->`, beside the
planning and execution blocks that `mr_update_description` writes. Three facts
shape it:

- **It merges, it does not rebuild.** A write reads the block, replaces the line
  whose backticked session name matches, and appends otherwise. The runtime wipes
  a session on merge, so a block rebuilt from the live session list would delete
  exactly the record it exists to keep; a line the merge cannot parse is kept
  as-is. A description that would come out identical is not written at all.
- **No agent owns it.** `replaceBlock` touches only its own block, and a docs
  MR's whole-body write carries the owned blocks through, so a plan write, an
  execution write and a documentation write all leave the index alone.
- **Push sync leaves descriptions alone.** `applyPushSync` mirrors a plan file's
  title to its MR and nothing else. The file is in the diff and linked from the
  planning block, so its text is not copied into the description.

The writer is the relay's shared identity (`GITLAB_TOKEN`), not a role PAT: the
line already names the role, and a per-role token would make the index depend on
which `KIT_TOKEN_<ROLE>` variables a pod happens to hold. It is bounded
(`SESSION_INDEX_TIMEOUT_MS`, 5s) and swallows its own failure — a failed read or
write is one `relay:` log line naming the MR and the session, never a token, and
the dispatch still reports what it did. A human who deletes the block gets it
back on that role's next dispatch.

## Surfaces

The relay serves a signed-in console at `/` and keeps the machine routes public.

| Path | Purpose |
|------|---------|
| `GET /` | Console (inbox, specs, tasks). Login screen without a session |
| `/auth/login`, `/auth/callback`, `POST /auth/logout` | GitLab OAuth with PKCE |
| `GET /api/session`, `/api/inbox`, `/api/projects`, `/api/specs`, `/api/task`, `/api/state` | JSON for the console; 401 without a session |
| `POST /api/task/comment` | Post a note as the signed-in person |
| `GET /debug` | The old dashboard, now signed in like the console: Rig session links, recent events, teed `relay:` logs (in-memory), and the operator start panel |
| `GET /health` | Probe (`ok` / `ok <commit>`) — Push health checks, public |
| `POST /hooks/gitlab` | GitLab webhook, public |
| `POST /api/redrive` | The nightly report asking for one more wake (below) |
| `GET /api/events` | Recent events for CI, `x-gitlab-token` = `KIT_WEBHOOK_TOKEN` |
| `GET /api/operator/projects` | `{ projects: [{ id, path, name }] }`, 60s cache |
| `GET /api/operator/mrs?projectId=` | `{ mrs: [{ iid, title, url, author, branch, labels }] }`, 25s cache per project |
| `GET /api/operator/env` | `{ names: [{ name, present }] }` — eight names, never a value |
| `POST /api/operator/start` | Start or continue an operator session (below) |

**The re-drive route.** `POST /api/redrive` is the one route a CI job has that can create a session.
It is gated exactly like `GET /api/events` — `x-gitlab-token` must equal `KIT_WEBHOOK_TOKEN`, and an
unset token refuses — because the holder of that token could already forge a webhook payload that
dispatches a role. Its body is `{ projectId, mrIid, role }` and nothing else: the relay composes the
prompt from what it reads, so a body carrying prompt or status text is refused rather than merged
into the wake.

What it adds is the ability to bypass the preflight's own-note latch, so its own re-checks are the
brake. Before dispatching it re-reads the merge request and refuses when it is not open, when a
person holds it (`human::question` or `status::blocked`), or when the labels no longer name the
requested role; it answers `skipped` when a session for that role and merge request is a live turn. The wake is an
ordinary dispatch (`reason=nightly_redrive`) with the waiting period in the prompt and the latch
unlocked; it writes no label, merges nothing, undrafts nothing, and its markers land on the merge
request because no comment carried it.

Those refusals and the skip are answered before anything is created. The dispatch itself is answered
*before* it finishes — the relay is Cloudflare-proxied and an origin slower than about 100 s gets a
524, which a cold session create can outlive. So `{ outcome: "sent" }` means the relay took the wake;
a dispatch that fails afterwards leaves its failure note on the merge request rather than changing
the answer.

The nightly `stalled-merges` job in `slopkit/agency` is its only caller; it reports on every
enrolled project, so the wakes it asks for name the project each finding is in. See
[`../docs/maintenance-checks.md`](../docs/maintenance-checks.md#the-nightly-re-drive).

The console needs `KIT_CONSOLE_OAUTH_CLIENT_ID`, `KIT_CONSOLE_OAUTH_CLIENT_SECRET`,
`KIT_CONSOLE_SECRET`, and `RELAY_PUBLIC_ORIGIN` (see [Secrets](#secrets-push--k8s-secret)). Without
`KIT_CONSOLE_SECRET` the session store is a null store, sign-in is refused, and nothing else about
the relay changes.

**Auth.** `/auth/login` starts GitLab OAuth with PKCE; the callback stores the session id in an
HttpOnly `kit_console` cookie and keeps only the SHA-256 hash of that id in Postgres
(`kit_console_sessions`, created on first use in the `FLUE_DATABASE_URL` database). The GitLab
access and refresh tokens are sealed with AES-256-GCM under `KIT_CONSOLE_SECRET`. Every GitLab read
and write the console makes uses the signed-in user's token, so a person sees exactly what their
account can see.

**Origin check.** A mutating request must carry an `Origin` equal to `RELAY_PUBLIC_ORIGIN`; a
request without one is allowed only when `Sec-Fetch-Site: same-origin`, i.e. a top-level same-origin
navigation. Unauthenticated `/api/*` answers 401, and a bad origin answers 403.

Register `https://relay.slopkit.dev/auth/callback` as the OAuth application's redirect URI.

**Sign-in failures say which step failed.** The callback names the stage in the
relay log and on the page: a GitLab error code (`invalid_grant` means the code
expired or was replayed by a reload — start again; `invalid_client` means the
relay's client id/secret is wrong), a profile lookup that GitLab would not
answer, or — as a 500 — a GitLab sign-in the relay could not store. That last
one is always the relay's Postgres, never the person's GitLab account.

**Review apps have their own origin.** Each deploy job names it: `deploy` sets
`RELAY_PUBLIC_ORIGIN=https://relay.slopkit.dev`, and `deploy_review` sets
`https://kit-relay-rev-${CI_COMMIT_REF_SLUG}.slopkit.dev` — the host Push names the preview app, and
the only host whose cookie the person will be carrying. Push evaluates `deploy.nix` with nothing but
`variables`, so the origin cannot be derived there; it has to be a job variable. It is also in
`GUARD_REQUIRED_REFS`, so a missing one reds the guard by name instead of shipping a console that
signs people in on the wrong host.

`RELAY_ALLOWED_ORIGINS` (`https://kit-relay-rev-*.slopkit.dev`) lets one image serve any preview: the
handler trusts a forwarded host only when it matches, so a forged `Host` header cannot turn sign-in
into an open redirect. A host outside the pattern falls back to `RELAY_PUBLIC_ORIGIN`.

Authorize and token exchange must use the **same** origin byte for byte, or GitLab rejects the
exchange as a mismatched `redirect_uri`. Both read it from `requestOrigin`; change the origin there
and nowhere else.

A review app therefore needs its own callback line on the GitLab application
(`https://kit-relay-rev-<branch-slug>.slopkit.dev/auth/callback`); GitLab accepts several redirect
URIs, one per line. That is the one manual step a preview costs.

**Inbox.** The needs-you band is a pure classifier over `status::*` labels, `human::question`, and
runtime session state: an open question, `status::blocked`, `kit::docs` at ready-for-review,
unmerged `status::deploy-approved`, and in-progress with no live turn — the cases no agent resolves
on its own. Rounds come from label events, capped at 12 lookups per request; a round it could not
read renders as no pips rather than a guess.

**Task screen.** `GET /api/task?projectId=<id>&iid=<n>` returns the MR with its conversation, read
with the person's bearer token. GitLab activity notes render as quiet system lines; agent notes carry
their `bot-` role. `POST /api/task/comment` posts as the person, so the note is theirs in GitLab and the
relay's preflight sees a human rather than a bot.

The `/debug` page's state clears when the pod restarts. The operator start panel lives there too,
behind the console sign-in; there is no second token to paste. The console cookie is sent to this
host only, so opening a Rig session Logs page on the runtime UI still asks for the runtime token.

### Starting an operator session

Pick a project in the start panel, optionally one of its open MRs, and press
Start. The relay creates or prompts `agency-operator-<conversationId>` and the
session is live in the Rig UI within a few seconds.

- **Conversation id.** With an MR the id is `<mrIid>-<projectId>`, the same key a
  mention on that MR derives, so a start joins the conversation an
  `@bot-operator` mention already opened. Without an MR it is
  `<yyyy-mm-ddThhmmss>-<projectId>` (UTC, no colons, because the id becomes a
  session name). The field is read-only unless you click "Customize id".
- **What the session gets.** The chat-stack clone, the forwarded secrets
  (`operatorCreateEnv`), `CI_PROJECT_ID`, and — with an MR —
  `CI_MERGE_REQUEST_IID`. Without those two the session's `mr_comment` would
  address whatever project the runtime defaulted to.
- **A project-only start cannot reply on an MR.** `mr_comment` needs a
  merge-request iid, so the panel says so in words. Start again with an MR.
- **Same session, not a second one.** The rule lives once, in
  `dispatchOperatorStart` (the CLI and the panel share it): a live session is
  prompted, a parked one (`stopped` / `suspended` / `archived`) is resumed on its
  home so its transcript survives, and a dead one is deleted before the recreate.
- **Readiness is a warning, not a blocker.** The list under the form reports which
  of the eight names are present (PAT, memory group, transcripts DSN, runtime
  pair, DeepSeek key, Brave key, operator repo URL, extra provider
  key). A missing model key means the session starts and its first turn fails, so
  the warning is the thing to read before pressing Start.

`POST /api/operator/start` takes `{ projectId, mrIid?, conversationId?, prompt? }`
(`prompt` capped at 8000 characters) and answers
`{ action, name, id, sessionUrl }`. Errors are `400` (non-numeric `projectId`,
`mrIid <= 0`, an id a session name cannot carry, an MR that does not belong to the
project — checked with one GitLab read before anything is created), `401` (no
console session and no bearer token), and `502` (the runtime is not configured or
refused the create).
None of them is a `500`. A browser that is not `Accept: application/json` gets the
HTML result page instead, so the form works without JavaScript.

### Who may start one

The routes behind `/api/operator/` accept the console session cookie — the panel
on `/debug`, where the browser is already signed in — or `Authorization: Bearer
<RIG_RUNTIME_TOKEN>` for scripts and tests, compared in constant time. The bearer
path fails closed when the relay has no `RIG_RUNTIME_TOKEN`; the console session
does not, because the signed-in person is the authority there.

There is no second sign-in. The console's GitLab OAuth (`/auth/login`) is the
human gate, and every operator route re-checks that session before it answers
401. Nothing needs to be pasted into the panel.

SSO stays off on the relay (`sso.enable = false` in `deploy.nix`), because GitLab
must reach `/hooks/*` without Authelia. The console session is what keeps
`/api/operator/*` to people who can sign in.

Request bodies over 64 KB are refused with `413` before they are buffered. The
GitLab webhook (`/hooks/gitlab`) allows 4 MB: a merge request event repeats the
description in `changes`, so a 20 KB description already makes a 70 KB event.
Every webhook the relay answers with an error (bad token, too large, unparseable,
no project, a handler failure) is logged as `relay: webhook refused …` and
recorded as a `webhook_refused` event with the project, merge request, GitLab
event kind and size it knew; GitLab does not retry those deliveries. The nightly
`webhook-deliveries` job reports them from GitLab's side
([maintenance checks](../docs/maintenance-checks.md)).

**Specs.** `GET /api/specs?projectId=<id>` lists the project's spec runs;
`&slug=<slug>` returns one with its epics and tasks. The tree comes from plan frontmatter on the
default branch — `kind`, `parent`, `spec`, and the `mr_iid` that `mr_open_draft` writes — joined to
every MR in any state for status, so a merged task reads as merged rather than as its last label. A
plan with no `mr_iid` renders as an unlinked row instead of borrowing a neighbour's status.

The `/debug` page's state clears when the pod restarts. The page is gated by the console sign-in
and the console cookie is sent to this host only, so opening a Rig session Logs page on the runtime
UI still asks for the runtime token there. Nothing is pasted into `/debug`.

## Deploy

Two Push apps from the same image. **`kit-relay`** (`deploy.nix`) is SlopKit's
own relay, used for prod and MR review apps. **`kit-relay-cloud`**
(`deploy-cloud.nix`) is the hosted relay; see [Hosted mode](#hosted-mode).
Agents run on the Rig runtime, not in these namespaces.

```bash
kubectl logs -n kit-relay -l app=relay --tail=100
```

## Secrets (Push → K8s Secret)

| Variable | Purpose |
|----------|---------|
| `RELAY_GITLAB_TOKEN` (or `GITLAB_GROUP_ACCESS_TOKEN`) | Webhook auth, issue sync, preflight, clone URL lookup |
| `RIG_RUNTIME_URL` | Rig supervisor base URL (set in `deploy.nix`) |
| `RIG_RUNTIME_TOKEN` | Bearer token for the Rig API, and the bearer scripts use for `/api/operator/*`. Never forwarded to a session: an operator session gets a token the relay mints from it for `session_stop` (`KIT_SESSION_CONTROL_TOKEN`, `src/runtime/rig-mint.ts`). On the hosted relay a tenant's handler holds its tenant's managing token here instead, never the shared runtime's (`src/tenants/tenant-runtime-token.ts`; 30 days, renewed with `replaces` 10 days before, stored as JSON with its id and expiry) |
| `KIT_WEBHOOK_TOKEN` | Inbound webhook auth; forwarded to the operator session |
| `KIT_MEMORY_GROUP` | Forwarded, so `memory_*` has a wiki target |
| `KIT_TOKEN_OPERATOR` | Operator PAT, forwarded as `GITLAB_TOKEN` on an operator session create (`operatorCreateEnv`), and read with `/user` so the relay knows which GitLab user id may dispatch an agent by mention (§ Operator dispatch, above). Point it at a machine identity, never a person's PAT: a person's notes would become mention-only and stop clearing `human::question` |
| `KIT_CONSOLE_OAUTH_CLIENT_ID` / `KIT_CONSOLE_OAUTH_CLIENT_SECRET` | GitLab OAuth application the console signs users in with |
| `KIT_CONSOLE_SECRET` | Seals console sessions' GitLab tokens (AES-256-GCM) and hashes session ids. Unset refuses sign-in |
| `RELAY_PUBLIC_ORIGIN` | Console origin: OAuth redirect base and the CSRF `Origin` check. Set per deploy job: `https://relay.slopkit.dev` in production, the review host in `deploy_review` |
| `FLUE_DATABASE_URL` | Postgres for the console session table and the silent-wake stream check. The relay's copy is **composed in `deploy.nix`** from `FLUE_PG_USER` / `FLUE_PG_PASSWORD` / `FLUE_PG_DATABASE` at `postgresql.postgresql.svc.cluster.local:5432`: the group `FLUE_DATABASE_URL` stays on `127.0.0.1` for discworld's `kubectl-postgres-tunnel`, and inside a pod that address is the pod itself (sign-in then dies with `ECONNREFUSED`). Same composition as `slopkit/rig`'s `deploy.nix` |
| `KIT_TOKEN_STEWARD` (and the other roles) | Forwarded as that session's `GITLAB_TOKEN` at dispatch |
| `RIG_TOKEN_<ROLE>` | Optional. That role's Rig child token, whose secret bag holds its PAT. With it the relay creates, reads, resumes and prompts the role's sessions as the child (a trigger carries it as `Authorization: Bearer`) and forwards no `GITLAB_TOKEN`; list and delete stay on `RIG_RUNTIME_TOKEN`. Not guarded: unset keeps the role on `RIG_RUNTIME_TOKEN`. See [docs/rig-child-tokens.md](../docs/rig-child-tokens.md) |
| `DEEPSEEK_API_KEY` | **Required.** The operator's model key; a started session cannot run without it. Guarded by `kit:assert-secrets` |
| `BRAVE_API_KEY` | `web_search` for the operator session. Not guarded: missing only disables search |
| `GAWK_PUSH_TOKEN` | quickpage push token, forwarded to every session (operator and role) as `GAWK_PUSH_TOKEN` so the `quickpage` skill can publish. Not guarded and not in the readiness list: missing only stops page publishing. `QUICKPAGE_URL` is forwarded too when set |

The relay is a secret holder now: it holds the operator's model key and that one only, plus the per-role PATs and the tokens it already needed. It forwards the model key to the operator session on create and uses the rest itself. The other agents' model keys stay off the relay entirely. Per-agent PATs (`KIT_TOKEN_OPERATOR`, `KIT_TOKEN_STEWARD`, …) *are* set here, because the relay forwards the matching one as each session's `GITLAB_TOKEN` at dispatch: the steward via `stewardCreateEnv`, the operator via `operatorCreateEnv`, the indexer's mention session via `indexerCreateEnv`, and every other role in the trigger request's session env. Without `KIT_TOKEN_OPERATOR` the operator session has no GitLab credential.

`DEEPSEEK_API_KEY` is in `REQUIRED` (`scripts/assert-required-env.ts`) and in
`GUARD_REQUIRED_REFS`. Adding a `variables.<NAME>` to `deploy.nix` means adding
the name there too; the drift test fails the build otherwise.

## Session env

The relay puts a small env on each session it creates, so a session reaches
this GitLab instance without relying on the shared Rig runtime env.

| Variable | Value | When sent |
|----------|-------|-----------|
| `GITLAB_TOKEN` | `KIT_TOKEN_<ROLE>` from the relay env | When that role's PAT is set and the role has no `RIG_TOKEN_<ROLE>` (then the PAT comes from the child token's bag). A role with neither gets no env at all. |
| `GITLAB_HOST` | `GITLAB_HOST` from the relay env, default `gitlab.techtailors.net` | Always. |
| `GAWK_PUSH_TOKEN` | `GAWK_PUSH_TOKEN` from the relay env | When set. Optional: without it the `quickpage` skill reports the missing token. `QUICKPAGE_URL` rides along when set. |
| `KIT_MEMORY_GROUP` | `KIT_MEMORY_GROUP`, else `CI_PROJECT_NAMESPACE` | When the relay can resolve it. `memory_*` tools target this group's `kit-memory` wiki. |

The guardian, janitor, steward, and indexer daily lanes send the same three
names on create through one forwarder, `roleCreateEnv` in `src/runtime/role-env.ts`.
Each lane passes its own PAT variable and its extras, so a new daily lane is one
call rather than another copy of the routine. The memory group follows the
shared `memoryGroupFromEnv` rule: `KIT_MEMORY_GROUP`, else
`CI_PROJECT_NAMESPACE`, else the directory part of `CI_PROJECT_PATH`. A lane
adds only what it needs: the guardian and janitor add `KIT_COMMIT_SHA`
(`KIT_COMMIT_SHA`, else `CI_COMMIT_SHA`), which `mr_comment` needs on a run with
no MR; the steward adds `BRAVE_API_KEY` for `web_search`; and the indexer adds
`FLUE_DATABASE_URL` (else `DATABASE_URL`) so its transcript window can read a
session's stream, plus the same commit so a page can name the tree its claims
describe. Extras are applied last, so a lane that names one of the three shared
variables gets what it asked for.

Session resolvers (`toolContextFromEnv`, `memoryConfigFromEnv`, and the relay's
`resolveCloneFromEnv`) build the API URL from `GITLAB_HOST` first, then
`CI_API_V4_URL`, then `https://gitlab.techtailors.net/api/v4`. A session that
inherits `CI_API_V4_URL=https://gitlab.com/api/v4` from the base layer still
talks to the self-hosted instance.

`layers/agency/default.nix` gives `KIT_MEMORY_GROUP` a default of `slopkit`.
Because the resolver prefers it over `CI_PROJECT_NAMESPACE`, a session with no
explicit value reads and writes the `slopkit` group's wiki even when the
project sits in another group.

## Tenants and connections

The variables above make the relay's own tenant, `default`, with one GitLab
connection: `bot-<role>` users with `KIT_TOKEN_<ROLE>`, the group token for
shared work, `KIT_WEBHOOK_TOKEN` on its hooks and the runtime in
`RIG_RUNTIME_URL` (`envTenant` in `src/tenants/env-tenant.ts`). Its hooks
arrive at `POST /hooks/gitlab`, as before.

More GitLab connections, on other instances or for other teams, live in the
relay's database and are managed with `scripts/tenants.ts`:

```bash
export FLUE_DATABASE_URL=postgres://…   # the relay's database
node --experimental-strip-types scripts/tenants.ts put-tenant acme "Acme" default
node --experimental-strip-types scripts/tenants.ts put-runtime acme default \
  https://rig.acme.example bao://tenant/acme/rig#token
node --experimental-strip-types scripts/tenants.ts put-connection acme-gitlab.json
node --experimental-strip-types scripts/tenants.ts list
```

A connection file names its forge, URLs, identity mode and where each
credential lives:

```json
{
  "id": "acme-gl",
  "tenantId": "acme",
  "forge": "gitlab",
  "apiUrl": "https://gitlab.acme.example/api/v4",
  "webUrl": "https://gitlab.acme.example",
  "identityMode": "single",
  "shared": { "username": "group_12_bot_agency", "tokenRef": "bao://tenant/acme/gitlab#token" },
  "webhookSecretRef": "bao://tenant/acme/gitlab#webhook",
  "memoryNamespace": "acme"
}
```

- **Identity modes.** `single` acts for every role as one access token;
  `per-role` and `machine-users` give each role its own account under `roles`
  (`{ "reviewer": { "username": …, "tokenRef": … } }`). A role with no account
  in those modes cannot act on that connection. `service` is the token for
  work that belongs to no role; it defaults to `shared`.
- **Summoning.** `@<identity> <role>` and `/agency <role>` work in every mode;
  `@<role-account>` works where roles have accounts.
- **Credentials are references.** `env://NAME` reads the relay's env;
  `bao://<path>#<field>` reads OpenBao or Vault KV v2, configured with
  `BAO_ADDR` (or `VAULT_ADDR`), `BAO_KV_MOUNT` (default `secret`), and either
  `BAO_TOKEN` or Kubernetes auth (`BAO_K8S_ROLE`, `BAO_K8S_MOUNT`). The store
  refuses a pasted value, and `list` prints references only.
- **Hooks.** A stored connection's hooks arrive at
  `POST /hooks/gitlab/<connection id>`. The relay builds that connection's
  handler from its own credentials and its tenant's default runtime; nothing
  of the `default` tenant's env (tokens, model keys, memory group) is in it.
  The handler creates and repairs project hooks with that URL, so add the
  connection's identity to a project and send one event (or run
  `ensure-webhook`) to enrol it.

### GitHub connections

A GitHub connection (`"forge": "github"`, `apiUrl` `https://api.github.com`,
`webUrl` `https://github.com`, or a GitHub Enterprise host's) receives its
deliveries at `POST /hooks/github/<connection id>`. The relay checks
`X-Hub-Signature-256` against `webhookSecretRef` before it reads anything else,
then builds one handler per repository.

```json
{
  "id": "acme-gh",
  "tenantId": "acme",
  "forge": "github",
  "apiUrl": "https://api.github.com",
  "webUrl": "https://github.com",
  "identityMode": "single",
  "shared": { "username": "acme-agency[bot]", "appId": "123456", "tokenRef": "bao://tenant/acme/github#private_key" },
  "webhookSecretRef": "bao://tenant/acme/github#webhook"
}
```

- **Apps.** An identity with an `appId` is a GitHub App, and its `tokenRef`
  names the App's private key. The relay mints an installation token for each
  repository it serves, and mints a new one before the old one expires. Point
  the App's webhook at the connection's URL. The relay adds no repository hooks
  for an App, so no event arrives twice.
- **Machine users.** In the `machine-users` mode each role's `tokenRef` is
  that account's PAT. The relay adds a repository hook for these, as on GitLab.
- **Words.** Labels keep agency's scoped names: `status::ready` is stored on
  GitHub as `status:ready`. Reactions are display only. Workflow runs count as
  the pipeline.
- **Sessions.** A session on GitHub gets `KIT_FORGE=github`,
  `GITHUB_REPOSITORY` and its role's token as `GITHUB_TOKEN`. It gets the same
  token as `GITLAB_TOKEN`, with `GITLAB_HOST` set to the GitHub host, because
  Rig reads its clone credential from those names. An installation token lasts
  an hour, so a session that runs longer loses forge access until its next
  wake.
- **Checks and merging.** The reviewer's and tester's verdicts are the
  commit statuses `agency/review` and `agency/test`; add them to the
  repository's required checks. `pr_merge` merges at once when the rules
  allow it, and otherwise turns on auto-merge.
- **Enrolment.** The relay creates the agency labels on a repository the first
  time an event shows `.slopkit/config.ts` (or `.mjs`) on its default branch,
  and refreshes them every six hours; a push to the default branch checks at
  once. Stored GitLab connections get the same, since their projects have no
  `kit:ensure-labels` job.
- **Starting work.** GitHub has no plan-file CI, so work starts from an issue
  or a pull request:
  - `/agency scaffolder` on an issue opens a draft spec pull request
    (`kit:spec`, `status:draft`, `.slopkit/specs/issue-<n>/SPEC.md`);
    `/agency planner` and `/agency developer` open a task
    (`.slopkit/plans/tasks/issue-<n>/plan.md`) at `status:draft` or
    `status:ready`. The plan file holds the issue's text and `mr_iid`, and says
    `Closes #<n>` (a task) or `Part of #<n>` (a spec). The pull request's own
    deliveries wake the role. One pull request per issue and lane: a second
    summon links it. Other roles answer with a note.
  - Summoning the scaffolder, planner or developer on a pull request with no
    status label first adds the lane labels for that step (`kit:task` and
    `status:ready` for the developer). A reviewer or tester summon stays a
    one-off.
- **Who may summon.** A comment or review whose author is not an owner,
  member or collaborator (`author_association`) wakes nothing.
- **One wake per state.** GitHub sends a delivery per label, so the relay waits
  2.5 s, reads the pull request's labels and wakes once per label state within
  a minute. The gate is per relay process.
- **Memory.** The agents' memory is the private repo `<org>/agency-memory`
  (the connection's `memoryNamespace` when set, else the repository's owner),
  with GitLab's `kit-memory` layout. The App cannot create a repository, so
  someone who can create repositories in the org runs, from an agency
  checkout with `gh` signed in:

  ```sh
  npm run memory:init -- <org>
  ```

  It creates the repo and, when the App is installed on selected repositories
  only, adds it to the installation (or prints the settings page to add it
  on). The relay names the org in a session's `KIT_MEMORY_GROUP` only while
  the App can read that repo, checking every five minutes while it is missing.
  Until then the sessions mount no `memory_*` tools, and the relay logs
  `no memory for <org>` with the command.
- **Not yet on GitHub:** the daily roles and the console.

### Daily roles

The relay starts the daily roles (`src/scheduler/`): every five minutes it
lists each GitLab connection's enrolled projects (member, not archived,
`.slopkit/config.ts` or `.mjs` on the default branch) and starts each job whose
slot on that project has passed today. Each job has a window in UTC, and each
project gets its own minute inside it (a hash of project and job, the same
every day), so sixty projects do not start sixty sessions in one tick. The
windows sit in DeepSeek's off-peak hours; peak is 01:00–04:00 and
06:00–10:00 UTC on weekdays, when tokens cost twice as much.

| Job | Default window (UTC) | CI job the relay plays | In-process run (stored connections) |
|---|---|---|---|
| `steward` | 10:00–10:30 | `steward-review` + `steward-page` (this repo) | none |
| `indexer` | 10:00–11:00 | `kit:indexer-review` | the indexer's daily session (not the map step, which needs a checkout) |
| `guardian` | 11:00–13:00 | `kit:guardian-review` | `runGuardianDaily` |
| `janitor` | 13:00–15:00 | `kit:janitor-review` | `runJanitorSurvey` |
| `documenter-sweep` | 15:00–17:00 | `kit:documenter-sweep` | `runDocumenterSweep` |

**The relay's own tenant** plays the project's manual CI job: the run gets a
checkout, a job log and the project's own CI/CD variables. A project asks for a
role by naming it in its `KIT_DAILY_JOBS` CI/CD variable (`guardian janitor`);
without it the job is not in its pipelines and the relay records
`via=ci skipped no kit:… in the last N main pipelines`. The relay looks for the
job in the five newest non-schedule default-branch pipelines, plays it, and the
next day retries it there. It never creates a pipeline, which would run the
project's deploy too. The own tenant is scheduled only with
`KIT_RELAY_SCHEDULER=on`, a protected CI/CD variable on `slopkit/agency`, so a
review app never starts a role.

**A stored connection** has no such jobs, so the relay runs the role itself
with the connection's env plus the project.

A connection moves a job with `"schedule": { "guardian": "09:30" }` (every
project at that minute) or `"12:00-14:00"` (spread), or turns it off with
`false`. Each run is claimed in `agency_daily_run` (one row per connection,
project, job and UTC day), so several relay pods start it once; the row keeps
the outcome. A relay down at a slot runs the job when it comes back, the same
day; a relay that restarts after the claim does not start it again. The
scheduler needs the database; without `FLUE_DATABASE_URL` it is off.

The janitor's daily run is the only thing that starts a clean-up by itself; a
merged `kit::refactor` starts nothing. When the job starts again the same day, by
its own retry or by hand, it leaves the day's session alone (`janitor-survey
join`); only a failed session is replaced. A person who wants another survey that
day plays `kit:janitor-survey`. Neither job starts a session once the janitor has
opened an MR that day (`janitor-survey skipped mr=!…`), and `mr_open_draft`
refuses a survey's second one on the same rule (`src/gitlab/janitor-lane.ts`).

Not yet: a project choosing a runtime other than its tenant's default
(`runtime` in `.slopkit/config.ts` is read by the config loader, not by the
relay), and the silent-wake detector on a tenant runtime, whose streams this
relay cannot read.

## Hosted mode

`KIT_HOSTED=1` makes a relay the hosted one. SlopKit runs it at
`relay.cloud.slopkit.dev` (`deploy-cloud.nix`), invite only. Self-hosting
stays the default; this is the other option.

- **No env tenant.** The registry serves stored tenants only.
  `POST /hooks/gitlab` and `POST /hooks/github` answer 404, and so do the
  routes that read or act across every tenant: `/debug`, `/api/state`,
  `/api/events`, the re-drive route and `/api/operator/*`. `/health` and the
  console stay; the console acts with the signed-in person's own token.
- **One App, one URL.** The public GitHub App delivers everything to
  `POST /hooks/github/app`. The relay checks `X-Hub-Signature-256` against the
  secret `KIT_GITHUB_APP_WEBHOOK_SECRET_REF` names before it reads anything.
- **Installations.** An `installation` or `installation_repositories` event is
  about the account in `installation.account`. Its tenant id is
  `gh-<account id>`, GitHub's numeric id, so a renamed login keeps its tenant;
  the tenant's name is the login, refreshed from each signed delivery. A login
  that does not fit a tenant id is ignored. Nothing is ever looked up by login:
  a login can be renamed and registered again by another account. A tenant made
  before ids were used (`gh-<login>`) is found by nothing; move it before
  deploying with `scripts/migrate-hosted-tenants.ts` (below).
  - An account approved from the waitlist has a tenant and no invite; its
    later installation events keep it admitted.
  - On the allow-list: `created`, `unsuspend`, `new_permissions_accepted` and
    every `installation_repositories` event put tenant `gh-<account id>` with one
    GitHub connection of the same id. Its identity is the App, in mode
    `single`: `<slug>[bot]`, key `KIT_GITHUB_APP_KEY_REF`, `appId`
    `KIT_GITHUB_APP_ID`. An existing tenant keeps its name and runtimes.
    `suspend` marks the tenant, and its deliveries then wake nothing.
  - Not on the list: the installation is recorded on the waitlist (login,
    installation id, account id, time) and nothing else happens. A row from
    before the account id was kept admits nobody until the migration fills its
    id in from its installation.
  - The waitlist and the invites are keyed by account id, not login: an
    installation is admitted only when its account's id is invited, and an
    account that registers a renamed login gets its own waitlist row instead
    of taking over the first account's. Approve and uninvite name the account
    id (`accountId`); an invite from before ids is uninvited by its login.
  - `deleted` removes the tenant (and its connection and runtimes) and the
    waitlist row.
- **Every other delivery** goes to the tenant of the account that sent it, to
  the same per-repository handler `/hooks/github/<connection id>` builds.
  Only installation events name the account, so the relay reads the
  repository's owner (or the organization) instead; an App receives
  deliveries only for repositories of accounts that installed it. A delivery
  for an account with no tenant, or a suspended one, gets 202 and wakes
  nothing.
- **Runtimes.** A tenant has no Rig runtime until one is registered with
  `put-runtime`; until then its wakes start nothing. Sessions on a hosted
  relay never receive the relay's database DSN (`relayDsnForSession`).

The allow-list is managed with `scripts/tenants.ts`:

```bash
export FLUE_DATABASE_URL=postgres://…   # the hosted relay's database
node --experimental-strip-types scripts/tenants.ts invite Acme-Corp --id 1234567   # gh api users/Acme-Corp --jq .id
node --experimental-strip-types scripts/tenants.ts waitlist
node --experimental-strip-types scripts/tenants.ts uninvite 1234567   # or the login of an invite from before ids
```

Inviting an account already on the waitlist makes its tenant at once. That
needs the App settings below in the script's env (`BAO_ADDR` and `BAO_TOKEN`
when they are references); without them the invite is kept and the relay makes
the tenant on the account's next delivery. `uninvite` stops future
admissions and leaves an existing tenant alone; `rm-tenant gh-<account id>`
removes it.

**Moving `gh-<login>` tenants** (once, with the hosted relay scaled to 0,
before deploying the relay that keys on ids; the steps are in rig's
`docs/ops/post-incident-rotation.md`): `scripts/migrate-hosted-tenants.ts`
reads the App's installations with its JWT. A legacy tenant holds nothing
id-like, so it is mapped by its login, and only when exactly one installation
has the login, that installation existed when the tenant was made, its account
existed before, it is not on the waitlist, and no console sign-in shows the
login held by another user id. Any sign of a rename in the run (a legacy tenant whose login no installation
has, an installation off the waitlist that matches no tenant, or a `gh-<n>`
tenant named `<n>`, an all-digit login's) turns auto-mapping off for every
tenant. Everything else is skipped with the reason; map
it by hand with `--map gh-<login>=<installation id>`. A journaled move wins over
a later `--map`, and is not resumed onto a `gh-<id>` it did not write;
`--forget gh-<login>` drops its journal entry. Every move prints the
account's id and creation time and the installation's id and creation time.

The dry run (the default) reads in a read-only transaction and writes
nothing. `--write` adds only the migration's columns and its journal table
(`agency_hosted_migration`), then moves each tenant: journal entry, new
tenant (runtimes, an own runtime's token, default runtime, suspension),
revoke its `hosted/gh-<login>` tokens on every SlopKit runtime, delete its
OpenBao paths, and remove the legacy tenant last. A run that stops is run
again and finishes from the journal. Waitlist rows get their installation's
account id; of rows sharing an installation, only the one with its current
login is kept. Invites from before ids are listed, never matched: invite them
again. It needs the relay's database and App settings and an OpenBao token
that may delete under `secret/metadata/tenant/`.

| Variable | Purpose |
|----------|---------|
| `KIT_HOSTED` | `1` turns hosted mode on |
| `KIT_GITHUB_APP_ID` | The App's numeric id; may be a `bao://` reference |
| `KIT_GITHUB_APP_SLUG` | The App's slug, so its comments are read as its own (`<slug>[bot]`); may be a reference |
| `KIT_GITHUB_APP_KEY_REF` | Reference to the App's private key |
| `KIT_GITHUB_APP_WEBHOOK_SECRET_REF` | Reference to the App's webhook secret |
| `KIT_CONSOLE_OAUTH_CLIENT_ID` / `_SECRET` | The App's OAuth client, for console sign-in with `KIT_CONSOLE_FORGE=github`; may be references |

Settings that may be references (`KIT_GITHUB_APP_ID`, `KIT_GITHUB_APP_SLUG`,
`KIT_CONSOLE_OAUTH_CLIENT_ID`, `KIT_CONSOLE_OAUTH_CLIENT_SECRET`,
`KIT_CONSOLE_SECRET`) are read once when the relay starts, on any relay; a
reference that cannot be read stops it there. `deploy-cloud.nix` names every
App setting under `bao://platform/github-app` and reads it as OpenBao role
`kit-relay-cloud`. Its database is its own (Push `postgres.enable`, the
`DATABASE_URL` in the pod). The CI jobs `deploy-cloud` and `wait-cloud` are
manual on the default branch.

### Accounts and runtimes

Admins and account owners manage tenants from the console instead of
`scripts/tenants.ts`. Every route below is under `/api/hosted/` and answers
404 unless `KIT_HOSTED=1` and the console signs in with GitHub
(`KIT_CONSOLE_FORGE=github`). Signed out is 401, not allowed is 403, and a write
from another origin is 403 `bad origin`.

- **Admin:** a GitHub user id in `KIT_HOSTED_ADMINS` (comma-separated
  `<login>:<user id>`, the login only a label; `gh api users/<login> --jq .id`).
  An entry without an id admits nobody and is logged. Admins use the console view `#/admin` and may act on any tenant.
- **Owner of a hosted tenant (`gh-<account id>`, named `<login>`):** for a user account, that user. For an
  organization, its owners. The relay asks GitHub with the signed-in person's
  own token on each request, one paginated
  `GET /user/memberships/orgs?state=active`, and matches organizations by
  numeric id. A route names its account by `tenantId` (`gh-<id>`), or by a
  login among the caller's own accounts; a tenant's stored name decides
  nothing. The GitHub App needs the Organization permission
  "Members: read", or that call fails for user tokens and no organization has
  an owner. Adding the permission to an existing App makes each organization
  that installed it accept the new permission; until it does, that
  organization has no owners (GitHub answers the membership call with 403). A
  GitHub rate limit is a 503, not a 403.
- **Runtime registrations.** A tenant has at most one runtime, and it is the
  tenant's default. A SlopKit runtime (an entry of `KIT_HOSTED_RUNTIMES`) is
  registered as `slopkit-<name>`. The owner's own runtime is registered as
  `own`.

| Action | Before approval (waitlist) | After approval |
|---|---|---|
| Request a SlopKit runtime | account owner (a wish, no effect) | nobody but an admin |
| Attach a SlopKit runtime | admin, when approving | admin only |
| Set own runtime | account owner | owner, any time |
| Remove the runtime | none | owner or admin |

An owner may move from a SlopKit runtime to their own, never back. An invite
made ahead of install may carry a SlopKit runtime. It is attached only when
admission creates the tenant, and used once: admission, approval and an
uninstall clear it, so a reinstall comes back without a runtime. An existing
tenant keeps its runtime. Inviting from the console a login that is already
on the waitlist is a 409 that points to Approve.

An own runtime is checked when it is saved, not on each wake. It must

- use `https`;
- not be on a SlopKit domain: the host of any `KIT_HOSTED_RUNTIMES` entry,
  its registrable domain (its last two labels, e.g. `slopkit.dev`) or any
  host under it (a trailing dot is ignored);
- resolve to no address in `KIT_HOSTED_BLOCKED_NETS` or in the ranges that
  are always blocked (private, loopback, link-local, unique-local, CGNAT,
  unspecified, IPv4-mapped IPv6);
- answer `GET <url>/v1/sessions` with `Authorization: Bearer <token>` with a
  2xx within 5 seconds. Redirects are not followed.

The token is written to OpenBao at `tenant/gh-<account id>/runtime/own`
(field `token`). The database keeps only the reference
`bao://tenant/gh-<account id>/runtime/own#token`. A refused runtime is a 422 that
names the failed check; OpenBao or GitHub being down is a 503.

| Route | Who | Purpose |
|---|---|---|
| `GET /api/hosted/me` | signed in | Roles, owned tenants and waitlisted accounts |
| `POST /api/hosted/onboarding` | owner, on the waitlist | Request a SlopKit runtime or set an own one before approval |
| `POST /api/hosted/runtime` | owner | Set the tenant's own runtime |
| `POST /api/hosted/runtime/remove` | owner | Remove the tenant's runtime |
| `GET /api/hosted/admin` | admin | Waitlist, invites, tenants and the offered runtimes |
| `POST /api/hosted/admin/approve` | admin | Admit a waitlisted account by `accountId`, with a runtime or none |
| `POST /api/hosted/admin/invite` | admin | Invite a login ahead of install, with an optional runtime |
| `POST /api/hosted/admin/uninvite` | admin | Withdraw an invite by `accountId` (or by `login`, one from before ids) |
| `POST /api/hosted/admin/runtime` | admin | Set or clear a tenant's SlopKit runtime |
| `POST /api/hosted/admin/remove` | admin | Remove a tenant |

The console shows `#/pending` to an owner whose account is waiting,
`#/settings` to an owner of an approved tenant, and `#/admin` to an admin.

| Variable | Purpose |
|----------|---------|
| `KIT_HOSTED_ADMINS` | Comma-separated admins as `<login>:<numeric GitHub user id>`; matched on the id |
| `KIT_HOSTED_RUNTIMES` | JSON list `[{ "name", "label", "url", "tokenRef", "triggerTokenRef"? }]` of SlopKit runtimes; tokens are references. `url` must be `https` |
| `KIT_HOSTED_BLOCKED_NETS` | Comma-separated CIDRs an own runtime may not resolve into; a bare IP is `/32` or `/128`. A malformed entry is an error. `deploy-cloud.nix` sets agentix's public address |

From a checkout, `scripts/tenants.ts invite <login> --runtime slopkit-<name>`
invites a login like the console's invite, with one difference: for a login
already on the waitlist it admits the account at once (the console sends you
to Approve instead). It exits 2 for a runtime that `KIT_HOSTED_RUNTIMES` does
not offer.

## Local run

```bash
export GITLAB_HOST=gitlab.techtailors.net
export GITLAB_TOKEN=glpat-…
export RIG_RUNTIME_URL=https://rig-runtime.slopkit.dev
export RIG_RUNTIME_TOKEN=…
export KIT_TOKEN_OPERATOR=glpat-…   # the operator session's GitLab credential
export DEEPSEEK_API_KEY=sk-…        # the operator session's model key
node --experimental-strip-types relay/server.ts
```

The console routes need the OAuth variables above plus `RELAY_PUBLIC_ORIGIN` and
`RELAY_ALLOWED_ORIGINS` (the last one is a literal in `deploy.nix`); without them `/`
still renders, but sign-in fails with the missing names. `GET /health` and `POST /hooks/gitlab` run
either way.

## Plans carry their own MR

`mr_open_draft` commits `mr_iid: <iid>` into the plan frontmatter on the MR's branch right after
the MR exists (commit message `plan: link <slug> to !<iid>`). That line is the only durable
plan → MR edge: `kit::spec` / `kit::epic` / `kit::task` labels carry the kind and no field carries
the parent, so a plan file without its own iid cannot be joined to its MR.

`mr_iid` also makes the file a mirror that the push webhook projects onto its merge request. One
mirror file owns one merge request: the push sync reads ownership across the pushed tree before
writing, so a target claimed by two files is reported with both paths and never written, even when
the push changed only one of them. A push writes only the mirror files among its changed paths,
taken from GitLab's compare read between the previous and new SHA rather than the webhook's
truncated commit list. It never writes a merged or closed merge request, and a state read that
fails is counted as failed rather than written blind. A push that touches no mirror file walks none
of the mirror tree; a range that cannot be resolved (no previous SHA, deleted ref, failed, empty or
truncated comparison) writes nothing and names the reason in the relay's push-sync log line and
event. Retyping a spec to a task moves the link from the brief to the task plan, so the tree keeps
one owner.

Backfill for plans that predate the write-back:

```bash
node --experimental-strip-types scripts/link-plan-mrs.ts            # dry run
node --experimental-strip-types scripts/link-plan-mrs.ts --apply    # write
```

It matches branch first and title second, never guesses: a branch with two MRs is `ambiguous` and
gets nothing. A plan whose matched merge request is already claimed by another mirror file is
`owned` and is not linked. It writes only the one line it adds, without a YAML round trip, so the
diff is the backfill and nothing else. The last line counts everything (`linked=N branch_only=N
unchanged=N unmatched=N ambiguous=N owned=N failed=N`) and the script exits 1 when a plan is
unmatched, ambiguous, already owned, or a lookup failed, so a CI run cannot look green with orphans
in it.

Two details matter if you write a script of your own against this code:

- **`collectPushItems` returns absolute paths.** Its caller passes the repo root to
  `readFile`/`writeFile` directly. Joining the root onto `item.path` again produces
  `<root>/<root>/.slopkit/…` and dies on the first file; relativise with
  `relative(projectRoot, item.path)` for a report, and use the absolute path as-is for the write.
- **The candidate branches are wider than `plan/<slug>`.** Real history has an epic on
  `plan/<slug>` (!45), a spec on `plan/<slug>` (!91) and a spec on the bare `<slug>` (!36), because
  the agent that opened the MR chose the branch. The alternates are candidates, not proof, so a slug
  whose history reused one branch can match two MRs — that is `ambiguous`, and it stays unlinked
  until a person picks the right one by hand.

A single GitLab 500 on a branch lookup does not abort the run: that plan is counted `failed`, the
rest still run, and the non-zero exit keeps the failure visible.

## Child projects

Set `KIT_WEBHOOK_URL` to this instance’s `/hooks/gitlab` path. Provide the
relay’s `KIT_WEBHOOK_TOKEN` (or the group `GITLAB_WEBHOOK_TOKEN`); `ensure-webhook`
refuses to register a hook without it.
`ensure-webhook` (CLI at setup, or first inbound webhook) registers Push / Issue / MR / Comment /
Pipeline hooks.
A branch push projects only the mirror files among its changed paths at that SHA and updates their
existing issues and open merge requests, with the same one-owner rule as above.

Pipeline events only reach a project’s hook once `kit:ensure-webhook` has re-run there after this
change; the registration is a PUT, so re-running updates the existing hook instead of duplicating
it. Until then a pipeline subscription on that project looks broken without being broken.

A daily cron does that re-run for you. `kit:ensure-webhook-daily` (manual, default branch) creates
one schedule per project that runs `kit:refresh-webhooks`, which walks the `slopkit` group and calls
`ensureProjectWebhook` on every enrolled project — archived projects, `slopkit/dev-agency/test-*`,
and `slopkit/kit-memory` are skipped, and so is a project another namespace shares into the group,
which the sweep names in a `skip shared project=…` line instead of refreshing. Create the cron once with `kit:ensure-webhook-daily` instead of
re-running `kit:ensure-webhook` by hand; the job is gated on `KIT_RUN_WEBHOOK_REFRESH`, so the
maintenance and guardian schedules do not fire it.

## Health

`GET /health` → `ok`
