# SlopKit webhook acceptor

GitLab webhooks hit this HTTP service. It creates or prompts named Rig
sessions. Issue events still start a `kit:sync-webhook` pipeline.

```text
GitLab webhook
  → kit-relay acceptor
      → Rig runtime (named sessions, Flue)
```

| Piece | Role |
|--------|------|
| **Acceptor** (`kit-relay`) | Validate webhooks, ignore bots/`kit-*`, resolve roles, call Rig. No Flue, no Nix. |
| **Runtime** | Named sessions `agency-{projectId}-{mrIid}-{role}`. Image `repo.slopkit.dev/agency-<role>:latest`. Clone the MR branch. Run Flue. |

No `next::` labels and no agent MR pipelines. Bot / `kit-*` note authors are
ignored so `mr_comment` does not loop.

Dispatch: MR **kit/status** labels, optional `@kit-*` mentions, and the previous
note’s agent when that differs from state.

| Event | Acceptor action |
|--------|-----------------|
| Issues / issue notes | Project pipeline for `kit:sync-webhook` |
| MR notes / kit/status changes | Preflight, then create or prompt the role session |
| `kit::spec` / `kit::epic` merge | Prompt the warm scaffolder session (`split` / `epic-split`); do not wipe |
| Other default-branch merge | Wipe sessions, then create documenter (`document`) on the merged MR |
| `kit::docs` merge | Wipe only |
| MR close | Wipe sessions named `agency-{projectId}-{mrIid}-*` |
| MR reopen | Cold-start marker for the next wake |
| Pipeline / matched MR (operator subscription) | Prompt the operator session that owns the matching subscription; never create one |

If Rig is down, the acceptor returns 5xx so GitLab retries the webhook.

Without the acceptor, MR comments and label-only status changes never wake agents.

## Wakes and the chat lane

Every wake the relay dispatches is delivered as a **chat-shaped turn** in the
Rig UI's primary chat lane — a human note, a `status::*` transition, a merge-time
split, a documenter run. No wake waits on Flue's signal classification to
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
| `wakeOrigin` | Who sent it — mirrors the `mode` on the wire (`agent`, `split`, `epic-split`, `document`); `agent` is the default |
| `wakeExpectsReply` | Whether this wake owes the MR a visible reply |

Origin and expectation are different axes: a human note and a documenter run are
both dispatched wakes, but only the note replies on that MR. Split / epic-split
and document fan-outs point at other MRs, and the wipe never prompts at all.
Both fields ride the payload → `context.json`, so a lane that wants the old
compact "activity" rendering can read them without re-deriving the wake.

### How a presenter tells the two apart

`src/relay/turn-lane.ts` is the one place that decision lives (`turnLane`,
`formatTurnLine`), so the next presenter does not re-derive it from the prompt
text: a human note is chat, a `split` / `epic-split` / `document` wake is
**activity** — visible, labelled with its origin, but not pretending to be
somebody's question.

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
3. **The runtime accepted the wake and the conversation stayed silent** — the
   detector below.

Two of those can run for one wake (the throw path and the background timeout),
so the note is gated **at most once per wake** — never at most once per
`(MR, role, mode, reason)`. The key is
`projectId:mrIid:role:mode:reason:<wake discriminator>`, where the discriminator
is the note id when the wake came from one, else the dispatch timestamp it was
stamped with. Without that last component the first silent wake on an MR would
suppress every later one, since `reason` is a small fixed set.

Which wakes expect a reply (`shouldNotifyMissingReply`, `src/relay/wake-delivery.ts`):

| Wake | `wakeExpectsReply` | Failure note |
|------|--------------------|--------------|
| Human note, `status::*` transition, MR opened (`mode=agent`) | true | yes |
| `kit::spec` / `kit::epic` merge (`mode=split` / `epic-split`) | false | no, the MR is already merged and this wake opens other MRs |
| Documenter run (`mode=document`) | false | no, it replies on the MR the merge came from, not the merged one |
| MR close / `kit::docs` merge (wipe) | false | no, a wipe never prompts |
| Steward / operator mention | false | no, those are conversation-scoped |

#### The silent-wake detector

The relay's `RuntimeApi` speaks Rig sessions only (`getByName` / `list` /
`create` / `prompt` / `delete` / `trigger`) — it cannot see that a wake it
handed to the runtime produced nothing. So after a successful trigger the relay
watches the conversation's durable Flue stream through `DispatchDeps.transcripts`
and posts the note if no `assistant_text_delta` arrives.

- **Where.** `agents/<role>/<conversationId>` — the path Flue's `agentStreamPath`
  writes, and the same join `src/tools/core/session-transcripts.ts` owns
  (`countTextDeltas`, shared, not copied).
- **Window.** `SILENT_WAKE_WINDOW_MS` (120s), polled every 5s. Long enough for a
  cold session's first model call to start streaming, short enough that the note
  lands while the MR is still being worked.
- **Scope.** Only reply-expecting wakes: a split / epic-split / document wake,
  a wipe, and the conversation-scoped mentions are never checked.
- **Failure is not silence.** A stream read that fails (no DSN, query error)
  returns `null` and the check stands down. Only a `0` delta count — a stream
  that exists and stayed empty — posts a note. `FLUE_DATABASE_URL` must be set
  on the relay for the detector to run at all; unset turns it off rather than
  fabricating a note.
- **At most once.** The check shares the failure-note key, so a wake whose
  dispatch already posted cannot post a second note.

## Dashboard

| Path | Purpose |
|------|---------|
| `GET /` | HTML: Rig session links, recent events, teed `relay:` logs (in-memory) |
| `GET /api/state` | JSON snapshot for the page poller |
| `GET /health` | Probe (`ok` / `ok <commit>`) — Push health checks |

State clears when the pod restarts. Paste a Rig API token in the page Settings
field (browser `localStorage`) before opening session Logs on the runtime.

## Deploy

One Push app (`deploy.nix`): **`kit-relay`**. Used for prod and MR review apps.
Agents run on the Rig runtime, not in this namespace.

```bash
kubectl logs -n kit-relay -l app=relay --tail=100
```

## Secrets (Push → K8s Secret)

| Variable | Purpose |
|----------|---------|
| `RELAY_GITLAB_TOKEN` (or `GITLAB_GROUP_ACCESS_TOKEN`) | Webhook auth, issue sync, preflight, clone URL lookup |
| `RIG_RUNTIME_URL` | Rig supervisor base URL (set in `deploy.nix`) |
| `RIG_RUNTIME_TOKEN` | Bearer token for the Rig API |
| `KIT_TOKEN_OPERATOR` | Operator PAT, forwarded as `GITLAB_TOKEN` on an operator session create (`operatorCreateEnv`) |

The acceptor must **not** receive model API keys. Per-agent PATs (`KIT_TOKEN_OPERATOR`, `KIT_TOKEN_STEWARD`, …) *are* set here, because the relay forwards the matching one as each session's `GITLAB_TOKEN` at dispatch: the steward via `stewardCreateEnv`, the operator via `operatorCreateEnv`, every other role in the trigger request's session env. Without `KIT_TOKEN_OPERATOR` the operator session has no GitLab credential.

Fallback for issue sync only: `PIPELINE_TRIGGER_TOKEN`.

## Local run

```bash
export GITLAB_HOST=gitlab.techtailors.net
export GITLAB_TOKEN=glpat-…
export RIG_RUNTIME_URL=https://rig-runtime.slopkit.dev
export RIG_RUNTIME_TOKEN=…
node --experimental-strip-types relay/server.ts
```

## Child projects

Set `KIT_WEBHOOK_URL` to this instance’s `/hooks/gitlab` path. Provide the
relay’s `KIT_WEBHOOK_TOKEN` (or the group `GITLAB_WEBHOOK_TOKEN`); `ensure-webhook`
refuses to register a hook without it.
`ensure-webhook` (CLI at setup, or first inbound webhook) registers Push / Issue / MR / Comment /
Pipeline hooks.
A branch push walks `.slopkit/specs` and `.slopkit/plans` at that SHA and updates existing issues/MRs.

Pipeline events only reach a project’s hook once `kit:ensure-webhook` has re-run there after this
change; the registration is a PUT, so re-running updates the existing hook instead of duplicating
it. Until then a pipeline subscription on that project looks broken without being broken.

A daily cron does that re-run for you. `kit:ensure-webhook-daily` (manual, default branch) creates
one schedule per project that runs `kit:refresh-webhooks`, which walks the `slopkit` group and calls
`ensureProjectWebhook` on every enrolled project — archived projects, `slopkit/dev-agency/test-*`,
and `slopkit/kit-memory` are skipped. Create the cron once with `kit:ensure-webhook-daily` instead of
re-running `kit:ensure-webhook` by hand; the job is gated on `KIT_RUN_WEBHOOK_REFRESH`, so the
maintenance and guardian schedules do not fire it.

## Health

`GET /health` → `ok`
