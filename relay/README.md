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

### When a wake goes silent

`DispatchDeps.notifyFailure` posts one MR note naming the role and the reason
when a reply-expecting wake cannot be delivered. Two paths can fail for one wake
(the dispatch throw and the background create-ready timeout), so the note is
gated **at most once per wake** by a `projectId:mrIid:role:mode:reason` key.

Which wakes expect a reply (`shouldNotifyMissingReply`, `src/relay/wake-delivery.ts`):

| Wake | `wakeExpectsReply` | Failure note |
|------|--------------------|--------------|
| Human note, `status::*` transition, MR opened (`mode=agent`) | true | yes |
| `kit::spec` / `kit::epic` merge (`mode=split` / `epic-split`) | false | no, the MR is already merged and this wake opens other MRs |
| Documenter run (`mode=document`) | false | no, it replies on the MR the merge came from, not the merged one |
| MR close / `kit::docs` merge (wipe) | false | no, a wipe never prompts |
| Steward / operator mention | false | no, those are conversation-scoped |

What is **not** covered yet: "the runtime accepted the wake but produced no
visible reply" is not observable from the relay today. `RuntimeApi` reads and
mutates sessions only (`getByName` / `list` / `create` / `prompt` / `delete` /
`trigger`), with no stream, transcript, or message read, so the note above fires
only when the dispatch failed or the session never became ready.

The human decided on 2026-10-14 that this is not the end state: the relay should
detect an accepted-but-silent wake server-side, by reading the Flue stream and
batches (`agents/<role>/<instanceId>`, the join
`src/tools/core/session-transcripts.ts` already owns) and posting when the
preflight window closes with no `assistant_text_delta` for the wake's
conversation. Share that join rather than copying it. The status of that work is
in `.slopkit/plans/tasks/relay-wake-visible-chat-turn/plan.md`, step 5.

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

The acceptor must **not** receive model API keys or per-agent PATs. Those stay
on the Rig runtime.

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
`ensure-webhook` (CLI at setup, or first inbound webhook) registers Push / Issue / MR / Comment hooks.
A branch push walks `.slopkit/specs` and `.slopkit/plans` at that SHA and updates existing issues/MRs.

## Health

`GET /health` → `ok`
