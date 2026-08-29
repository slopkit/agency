# SlopKit webhook relay

Receives GitLab issue / MR / note webhooks and triggers a child pipeline with
`KIT_*` variables for `kit:sync-webhook` (and related agent jobs).

## Run

```bash
export GITLAB_HOST=gitlab.techtailors.net
export GITLAB_PROJECT_ID=<numeric id>
export PIPELINE_TRIGGER_TOKEN=<trigger token>
node --experimental-strip-types relay/server.ts
```

Point a project webhook at `POST /hooks/gitlab` (Issue, Merge request, and Note events).

No agent logic lives here — only trigger + variables.
