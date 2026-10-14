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
