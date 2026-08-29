# SlopKit webhook relay

Receives GitLab issue / MR / note webhooks and creates a pipeline on the
**source project** (from the webhook payload) with `KIT_*` variables for
`kit:sync-webhook` and `kit:agent:dispatch`.

Deployed by SlopKit Push as **kit-relay** → https://relay.slopkit.dev  
Webhook URL for children: `https://relay.slopkit.dev/hooks/gitlab`

Without this relay, MR comments and label-only status changes do not run agents.

## Auth

Deploy uses `RELAY_GITLAB_TOKEN` (preferred) or `GITLAB_GROUP_ACCESS_TOKEN`.
Use a **user** PAT (e.g. `kit-relay`) that is Maintainer on **every** child
group (`dev-agency`, `slopkit`, …). A single-group bot GAT returns 404 on other
groups and drops label/note dispatches. Fallback:
`PIPELINE_TRIGGER_TOKEN` (per-project trigger token).

Bot notes and `kit-*` agent usernames are ignored so `mr_comment` does not loop.

Relay resolves the agent role from MR labels, stamps `next::<role>` on the MR,
then creates an **MR pipeline**. If the stamp fails, the pipeline is still
created. Custom variables are not applied on that endpoint (GitLab CE);
`kit:agent:*` jobs prefer `$CI_MERGE_REQUEST_LABELS` matching `next::<role>`,
else fall back to kit/status defaults. The agent job clears `next::` when it
starts.

**Do not** create a relay pipeline on MR **open/reopen** — GitLab already starts
one; a second run caused duplicate `kit:agent:*` jobs that skipped each other.
Relay creates pipelines for **notes** and MR **updates** that change `kit::` /
`status::` labels. Pipeline churn, description edits, and `next::` set/clear are
ignored. Issue events still use `POST /pipeline` (`source=api`) with
`KIT_EVENT=issue`.


## Local run

```bash
export GITLAB_HOST=gitlab.techtailors.net
export GITLAB_TOKEN=glpat-…
node --experimental-strip-types relay/server.ts
```

## Child projects

Set CI/CD variable `KIT_WEBHOOK_URL=https://relay.slopkit.dev/hooks/gitlab`.  
`kit:sync-push` runs `ensure-webhook.ts` to register Issue / MR / Comment hooks.

## Health

`GET /health` → `ok`

## Logs

Stdout only: listen banner, ignored events, each create-pipeline attempt, and
GitLab error bodies. On the review/prod Push deploy:

```bash
kubectl logs -n kit-relay-rev-<slug> -l app=relay --tail=100
# or prod namespace once deployed
```
