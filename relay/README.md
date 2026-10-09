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

## Session env

The relay puts a small env on each session it creates, so a session reaches
this GitLab instance without relying on the shared Rig runtime env.

| Variable | Value | When sent |
|----------|-------|-----------|
| `GITLAB_TOKEN` | `KIT_TOKEN_<ROLE>` from the relay env | When that role's PAT is set; otherwise the relay sends no env at all. |
| `GITLAB_HOST` | `GITLAB_HOST` from the relay env, default `gitlab.techtailors.net` | Always. |
| `KIT_MEMORY_GROUP` | `KIT_MEMORY_GROUP`, else `CI_PROJECT_NAMESPACE` | When the relay can resolve it. `memory_*` tools target this group's `kit-memory` wiki. |

The steward and guardian daily lanes send the same `GITLAB_HOST` and
`KIT_MEMORY_GROUP` on create. The guardian also sends `KIT_COMMIT_SHA`, which
`mr_comment` needs on a run with no MR.

Session resolvers (`toolContextFromEnv`, `memoryConfigFromEnv`, and the relay's
`resolveCloneFromEnv`) build the API URL from `GITLAB_HOST` first, then
`CI_API_V4_URL`, then `https://gitlab.techtailors.net/api/v4`. A session that
inherits `CI_API_V4_URL=https://gitlab.com/api/v4` from the base layer still
talks to the self-hosted instance.

`layers/agency/default.nix` gives `KIT_MEMORY_GROUP` a default of `slopkit`.
Because the resolver prefers it over `CI_PROJECT_NAMESPACE`, a session with no
explicit value reads and writes the `slopkit` group's wiki even when the
project sits in another group.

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
