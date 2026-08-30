# SlopKit webhook relay + agent workers

## Architecture

```text
GitLab webhook
  → kit-relay acceptor (HTTP, enqueue only)
      → Postgres kit_agent_jobs
          → kit-agent-worker
              → PVC sandbox /var/lib/kit-agent/{project}/{mr}/{role}/
              → devenv keep-alive → flue run
```

| Piece | Role |
|--------|------|
| **Acceptor** (`kit-relay`) | Validate webhooks, ignore bots/`kit-*`, resolve roles, enqueue. No Flue, no Nix. Domain: `relay.slopkit.dev`. |
| **Queue** | Postgres table `kit_agent_jobs` (same `FLUE_DATABASE_URL` as Flue). |
| **Worker** (`kit-agent-worker`) | Claim jobs (serialized per project/MR/role), manage sandboxes, run Flue inside devenv. |
| **PVC** | 50Gi at `/var/lib/kit-agent`. Wipe on MR merge/close. |

No `next::` labels and no agent MR pipelines. Bot / `kit-*` note authors are
ignored so `mr_comment` does not loop.

Dispatch: MR **kit/status** labels, optional `@kit-*` mentions, and the previous
note’s agent when that differs from state.

| Event | Acceptor action |
|--------|-----------------|
| Issues / issue notes | Project pipeline for `kit:sync-webhook` |
| MR notes / kit/status changes | Enqueue agent job(s) |
| `kit::spec` / `kit::epic` merge | Enqueue scaffolder `split` / `epic-split`, then `wipe` |
| MR close | Enqueue `wipe` |
| MR reopen | Cold-start marker for the next wake |

Without the acceptor, MR comments and label-only status changes never wake agents.

## Deploy shape

Two Push apps (see `deploy.nix` + `deploy-worker.nix`):

1. **`kit-relay`** — acceptor only. Used for prod and MR review apps.
2. **`kit-agent-worker`** — workers + 50Gi PVC. Default branch only (avoids
   preview domain clashes with a fixed worker hostname).

```bash
# Acceptor logs
kubectl logs -n kit-relay -l app=relay --tail=100
# or review: kit-relay-rev-<slug>

# Worker logs
kubectl logs -n kit-agent-worker -l app=kit-agent-worker --tail=100
```

### Worker image

`worker/Dockerfile` is based on `ghcr.io/cachix/devenv` with Node 26 and git
from nix. On wake it runs `devenv shell -- sleep infinity` as a keep-alive and
invokes Flue via `devenv shell -- npx flue run …` when `KIT_USE_DEVENV=1`
(default). Idle sandboxes sleep after `KIT_AGENT_IDLE_MS` (default 30m).

Nix builds use a **local file binary cache** on the worker PVC
(`KIT_NIX_CACHE=/var/lib/kit-agent/nix-cache`): the entrypoint adds it as a
trusted `file://` substituter and a post-build-hook copies new store paths
into that directory. No Cachix.

## Secrets (Push → K8s Secret)

### Acceptor (`deploy.nix`)

| Variable | Purpose |
|----------|---------|
| `RELAY_GITLAB_TOKEN` (or `GITLAB_GROUP_ACCESS_TOKEN`) | Webhook auth / issue sync pipelines |
| `FLUE_DATABASE_URL` | Enqueue into `kit_agent_jobs` |

Acceptor must **not** receive model API keys or per-agent PATs.

Fallback for issue sync only: `PIPELINE_TRIGGER_TOKEN`.

### Worker (`deploy-worker.nix`)

Wired into the worker Secret (SecretSpec provider `env` — see
`agent-devenv/secretspec.toml`):

| Variable | Purpose |
|----------|---------|
| `FLUE_DATABASE_URL` | Queue + Flue session Postgres |
| `KIT_TOKEN_SCAFFOLDER` … `KIT_TOKEN_TESTER` | Per-role GitLab PATs (unprotected group vars) |
| `DEEPSEEK_API_KEY` | Default model provider |
| `RELAY_GITLAB_TOKEN` / `GITLAB_GROUP_ACCESS_TOKEN` | Fallback `GITLAB_TOKEN` for clone/preflight |
| `KIT_QUEUE_MIGRATE=1` | Apply queue schema on boot (set in deploy) |
| `KIT_AGENCY_ROOT` / `KIT_AGENT_SANDBOX_ROOT` | Paths (set in deploy) |
| `KIT_NIX_CACHE` | Local Nix file cache on the PVC (set in deploy) |
| `SECRETSPEC_PROVIDER=env` | devenv SecretSpec reads process env |

Optional:

- `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` — if `FLUE_MODEL` uses those providers
- `FLUE_MODEL` — override hardcoded default
- `KIT_CLONE_URL` / `KIT_CLONE_BRANCH` — pin clone; otherwise the worker fetches
  `http_url_to_repo` + MR `source_branch` per job
- `KIT_MEMORY_GROUP` / `KIT_MEMORY_PROJECT` — wiki refresh into sandbox `wiki/`
- `KIT_AGENT_IDLE_MS` — warm idle timeout (default 1800000)
- `KIT_USE_DEVENV=0` — force plain `npx flue` (debug)

## Local run

### Acceptor

```bash
export GITLAB_HOST=gitlab.techtailors.net
export GITLAB_TOKEN=glpat-…
export FLUE_DATABASE_URL=postgres://…
node --experimental-strip-types relay/server.ts
```

### Worker

```bash
export FLUE_DATABASE_URL=postgres://…
export KIT_AGENCY_ROOT="$(pwd)"
export KIT_AGENT_SANDBOX_ROOT=/tmp/kit-agent   # or PVC path
export KIT_QUEUE_MIGRATE=1
export KIT_TOKEN_DEVELOPER=glpat-…             # etc.
export DEEPSEEK_API_KEY=…
npm run kit-agent-worker
```

## Child projects

Set `KIT_WEBHOOK_URL=https://relay.slopkit.dev/hooks/gitlab`.
`kit:sync-push` registers Issue / MR / Comment hooks via `ensure-webhook.ts`.

## Health

`GET https://relay.slopkit.dev/health` → `ok`
