# Agent identities + specific webhook dispatch

Date: 2026-08-29  
Status: approved for implementation
  
Depends on: SlopKit Flue agency (merged)

## Problem

Webhook pipelines today create a generic `kit:agent:dispatch` job that picks a role at runtime from MR labels. The same pipelines always run `kit:sync-webhook` whenever `KIT_EVENT` is set, including agent-only note/MR events. Sync-pull is still a stub, so that job is wasted.

All agents also share one group token, so MR comments and commits look like one bot. We want distinct GitLab users (name + avatar) per role, defined next to each agent, provisioned on the instance, and granted access on child projects.

## Goals

- Relay (or API create-pipeline) sets `KIT_AGENT_ROLE` so CI runs the matching `kit:agent:*` job — no generic dispatcher.
- `kit:sync-webhook` only for events that need GitLab→fs sync (v1: `KIT_EVENT == "issue"`).
- One GitLab user per agent identity: display name `Name (role)`, username `kit-<role>`, unique avatar, own PAT.
- Identity metadata lives in the agent specification / shared registry.
- Agency: manual job on the default branch to create/update users, avatars, group membership, and PAT CI variables.
- Children: manual job that adds those users as project members on that project.
- Sherlock (debugger) identity defined now; CI wiring deferred.

## Non-goals (this change)

- Implementing the debugger agent or `kit:agent:debugger` job.
- Real sync-pull payload wiring beyond the existing stub entrypoint.
- EE service accounts (instance is CE; use normal users + admin APIs).
- Rotating PATs on every child pipeline.

## Cast

| Role | Display name | Username |
|------|----------------|----------|
| scaffolder | Richard (scaffolder) | `kit-scaffolder` |
| planner | Hermione (planner) | `kit-planner` |
| developer | Elliot (developer) | `kit-developer` |
| reviewer | Gilfoyle (reviewer) | `kit-reviewer` |
| tester | Donna (tester) | `kit-tester` |
| debugger (later) | Sherlock (debugger) | `kit-debugger` |

Email pattern: `kit-<role>@users.noreply.<GITLAB_HOST>`.

## Identity in agent specs

Each agent module exports a static identity (example):

```ts
Scaffolder.identity = {
  role: "scaffolder",
  username: "kit-scaffolder",
  name: "Richard (scaffolder)",
  email: "kit-scaffolder@users.noreply.gitlab.techtailors.net",
  avatar: /* path or URL to PNG under src/identities/avatars/ */,
};
```

Shared registry `src/agents/identities.ts` lists all identities (including Sherlock) for provisioning scripts and CI membership jobs.

Avatars: one committed PNG per character under `src/identities/avatars/`.

## Provisioning (agency)

**Job:** `kit:ensure-identities` in the **agency** `.gitlab-ci.yml` only.

```yaml
rules:
  - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    when: manual
```

Not on every default-branch pipeline — manual play only. Same script runnable locally with an admin token.

**Script:** `scripts/ensure-agent-identities.ts` (admin `GITLAB_TOKEN`).

For each identity:

1. Find or create user (`GET /users?username=…`, else `POST /users` with `skip_confirmation`).
2. Set name + upload avatar.
3. Ensure membership on identities home group (`KIT_IDENTITIES_GROUP`, default `dev-agency`) at Maintainer.
4. If group CI var `KIT_TOKEN_<ROLE>` is missing (or `--rotate`): create PAT via admin user-tokens API (`api`, `read_repository`, `write_repository`) and write a masked **group** variable (`KIT_TOKEN_SCAFFOLDER`, …). Variables are **not** protected so unprotected MR branches receive them.

Idempotent: re-runs refresh name/avatar/membership; do not recreate existing users.

## Child project membership

**Job:** `kit:ensure-agent-members` in `templates/gitlab-ci/agentic.yml`.

```yaml
rules:
  - if: $CI_PIPELINE_SOURCE == "merge_request_event" || $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    when: manual
```

Manual only — not auto on every child pipeline. Play it once per project (or after new identities appear).

- Uses the shared group/project token (not per-agent PATs).
- For each registry username that exists: add as **project** member at Maintainer if missing.
- Idempotent. Does not create users or PATs (agency manual job owns that).
- Skip usernames that do not resolve yet (e.g. Sherlock before first ensure).

Why project-level: covers membership locks and projects outside the home group even when group inheritance should already apply.

## Runtime auth

- `kit:agent:<role>` sets `GITLAB_TOKEN` from `KIT_TOKEN_<ROLE>` for that job.
- Tools (`mr_comment`, labels, etc.) and `git_push_branch` use that token; commits use the identity name/email.
- Relay / sync / ensure-members keep using the shared group token.
- Bot detection: treat `kit-*` usernames as bots so agent notes do not re-fire the webhook relay.

## Webhook dispatch

**Relay** on MR note / MR update:

1. Resolve project + MR iid from the payload.
2. Fetch MR labels (group token).
3. `roleFromLabels` → set `KIT_AGENT_ROLE` (omit / no pipeline if no role).
4. Pass `KIT_MR_IID`, `KIT_NOTE_BODY`, `KIT_MESSAGE` as today.
5. Create pipeline on default branch via `POST /pipeline` (source `api`) or trigger token fallback.

Issue events: set `KIT_EVENT=issue` only — no `KIT_AGENT_ROLE`.

**CI rules**

- Drop webhook use of `kit:agent:dispatch`.
- Each `kit:agent:*` matches MR label rules **and**  
  `($CI_PIPELINE_SOURCE == "api" || $CI_PIPELINE_SOURCE == "trigger") && $KIT_AGENT_ROLE == "<role>"`.
- `kit:sync-webhook`:  
  `($CI_PIPELINE_SOURCE == "api" || $CI_PIPELINE_SOURCE == "trigger") && $KIT_EVENT == "issue"`.
- Agent note/MR pipelines therefore run only the matching agent job. Membership is a separate manual play.

`agent-run` continues to check out `refs/merge-requests/:iid/head` for `api`/`trigger`, and folds `KIT_NOTE_BODY` into the agent message.

Move `roleFromLabels` into a shared module used by the relay and tests.

## Testing

- Unit: identity registry shape; `roleFromLabels`; relay maps note → `KIT_AGENT_ROLE` when labels are supplied (mock fetch).
- Unit/script dry-run: ensure-identities / ensure-members no-op paths.
- Integration (optional follow-up): manual ensure on agency → child MR comment → pipeline shows `kit:agent:<role>` only, comment author is that user.

## Open follow-ups (out of scope)

- Wire Sherlock / debugger agent and job.
- Richer sync events (MR description → fs) without re-attaching sync to every agent pipeline.
- Avatar art polish beyond first-pass PNGs.
