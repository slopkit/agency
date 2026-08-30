# SlopKit webhook relay

Receives GitLab issue / MR / note webhooks at
`https://relay.slopkit.dev/hooks/gitlab`.

- **Issues** (and issue notes): create a project pipeline for `kit:sync-webhook`.
- **MR notes / kit/status label changes**: enqueue agent jobs in Postgres
  (`kit_agent_jobs`). Workers run Flue in devenv sandboxes.
- **MR merge**: queue scaffolder `split` / `epic-split` when the MR has
  `kit::spec` / `kit::epic`, then a `wipe` job for that MR.
- **MR close**: enqueue `wipe`.
- **MR reopen**: set a cold-start marker so the next agent wake can explain the
  prior wipe.

No `next::` labels and no agent MR pipelines. Bot / `kit-*` note authors are
ignored so `mr_comment` does not loop.

Without this relay, MR comments and label-only status changes never wake agents.

## Auth

Deploy uses `RELAY_GITLAB_TOKEN` (preferred) or `GITLAB_GROUP_ACCESS_TOKEN`.
Use a **user** PAT (e.g. `kit-relay`) that is Maintainer on every child group.
Queue enqueue needs `FLUE_DATABASE_URL` (same Postgres as Flue). Fallback for
issue sync only: `PIPELINE_TRIGGER_TOKEN`.

## Local run

```bash
export GITLAB_HOST=gitlab.techtailors.net
export GITLAB_TOKEN=glpat-…
export FLUE_DATABASE_URL=postgres://…
node --experimental-strip-types relay/server.ts
```

## Child projects

Set `KIT_WEBHOOK_URL=https://relay.slopkit.dev/hooks/gitlab`.
`kit:sync-push` registers Issue / MR / Comment hooks via `ensure-webhook.ts`.

## Health

`GET /health` → `ok`

## Logs

Stdout: listen banner, ignored events, enqueue counts, sync pipeline results.
On the review/prod Push deploy:

```bash
kubectl logs -n kit-relay-rev-<slug> -l app=relay --tail=100
```
