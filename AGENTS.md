# CI Status Checks

## Wait for CI Pipeline

After pushing changes, use the `scripts/wait-ci.sh` script to wait for the current commit's CI
pipeline to complete and view the full logs:

```bash
./scripts/wait-ci.sh
```

This script:

1. Gets the current commit SHA
2. Waits for the pipeline to be created (up to 60 seconds)
3. Polls for pipeline completion
4. Outputs the full log of each job when finished
5. Exits immediately after the pipeline completes

Exit codes:

- `0` - Pipeline succeeded
- `1` - Pipeline failed or was canceled

## Manual CI Status Check

Use `glab ci list --per-page 5` to list recent pipelines.

Use `GLAB_NO_PROMPT=1 glab ci status --live` to monitor CI pipeline status in real-time.

## GitLab Instance Configuration

```bash
GITLAB_HOST=gitlab.techtailors.net
```

## Package CI

Agency package checks run on Node 26 (`npm ci`, `npm run check:types`, `npm test`). Child projects
include `templates/gitlab-ci/agentic.yml` and need `GITLAB_TOKEN` plus a model provider key.

---

# SlopKit Agentic Workflow

This repo is the `@slopkit/agency` package: Flue agents + GitLab CI template for child projects.

## Hybrid local ↔ GitLab

- All agentic files live under **`.slopkit/`** (config, specs, plans, notes, optional agent/skill overlays).
- Edit plans and code locally with Cursor / Claude / OpenCode.
- **Push** → `kit:sync-push` updates GitLab issues/MRs from the filesystem.
- **GitLab comments/description edits** → webhook → `kit:sync-webhook` writes back into `.slopkit/` (sync MR on conflict).
- Conversations are mirrored in `notes.md` beside each work item.

## Agents

| Agent | Job | Role |
|--------|-----|------|
| Scaffolder | `kit:agent:scaffolder` | Size specs; tiny → one `kit::task`; larger → epics/tasks; `kit::spec` MRs |
| Planner | `kit:agent:planner` | Deepen draft `kit::epic` / `kit::task` plans |
| Developer | `kit:agent:developer` | Implement on the plan MR; ready-for-review |
| Reviewer | `kit:agent:reviewer` | Request changes or approve |
| Tester | `kit:agent:tester` | Preview verify; request fixes or deploy-approve |

Status is a **state machine**. Agents call **`mr_set_status` only** (role-scoped). That one call also undrafts / GitLab-approves / requests-changes as side effects. Do not use raw `glab` for mutations.

**Round budget:** max 5 review/test cycle label events since the last `status::blocked` (from MR history API). At the cap, go to `blocked`. Only a human leaves `blocked`.

## Layout

```text
.slopkit/
  config.ts
  specs/<slug>/SPEC.md
  plans/milestones|epics|...
  agents/   # optional overrides
  skills/   # optional overrides
```

Model: hardcoded default → `FLUE_MODEL` → `.slopkit/config.ts` → optional per-agent override.

## Learned User Preferences

- Prefer agency-owned complexity: this repo publishes the CI template/component; child projects `include:` it and override locally
- Prefer Flue (Node) for agents in GitLab CI over bespoke OpenCode/Handlebars templating and running
- Agent model: hardcoded default `deepseek/deepseek-v4-flash`, then `FLUE_MODEL` / `.slopkit/config.ts`, then optional per-agent override
- Prefer hybrid sync via CI (push/MR) and webhooks: filesystem plans and GitLab issues/MRs (including conversation threads) stay in sync both ways; document the workflow in AGENTS.md
- Prefer a single `.slopkit/` tree for all agentic project files (plans, issue/MR mirrors, agents, skills, AGENTS.md, config.ts), not scattered `plans/` / `src/agents` / `.agents` / root paths
- Prefer SlopKit-owned `.slopkit/config.ts` that wraps Flue; do not expose `flue.config.ts` to child projects
- Prefer custom GitLab UI via CE `app/views` overlays only; do not override GitLab core or flip CE onto EE paths
- Prefer `kit:agent:*` (and related kit) CI jobs on merge-request pipelines only, not parallel branch pipelines
- Prefer upstream agent skills with only minimal SlopKit-setup edits; commit pristine copies before adaptations when reviewable diffs matter; mount `unslop` on all agents for human-facing notes and artifacts
- Prefer per-agent GitLab identities (`kit-*` users with named personas) so agents comment and act as themselves, not a shared CI bot
- Prefer webhook dispatch via `next::<role>` on the MR (then matching `kit:agent:*` job) — not a generic `agent:dispatch`; do not rely on custom CI variables on Create MR pipeline (CE does not attach them)
- Prefer manual `kit:ensure-agent-identities` / `kit:ensure-agent-members` on the default branch only (never auto on every pipeline)

## Learned Workspace Facts

- This project is migrating under the SlopKit umbrella/org; child customization root is `.slopkit/`
- Agentic runtime is Node + Flue (`local()` on the CI job checkout, no clone server); plans/labels/MR shapes follow Flue primitives (skills/tools/AGENTS.md) rather than a straight OpenCode port
- Local Node 26 comes from devenv (`devenv.nix` / `devenv shell`)
- Package and integration CI jobs pin to the discworld nix shell runner for faster execution; default-branch integration tests run separately from relay deployment, then wait for relay on master
- Flue agent session/state persists across MR work rounds via Postgres (db-operator / kubenix `slopkit-agency`); discworld reaches it via system `kubectl-postgres-tunnel` on `127.0.0.1:5432` (group `FLUE_DATABASE_URL` / `FLUE_PG_HOST`); do not expose Postgres on the LAN; wire DB access into child CI without committing secrets
- `kit:agent:*` jobs run `src/cli/agent-run.ts` preflight: skip when this role already succeeded (real flue run, not a skip job) or is in-flight on the MR unless a human changed `status::*`/`kit::*` labels since; re-runs get MR notes/commits/labels injected into `--message`
- After a `kit::spec` MR merges to the default branch, `kit:spec:split` runs scaffolder in `KIT_AGENT_MODE=split` (ignores refine-success latch); tools `spec_split_to_plans` + `mr_open_draft` write plans and open draft epic/task MRs; all agents use real `mr_comment`
- CLIs run under Node `--experimental-strip-types` (strip-only): no constructor parameter properties; ESLint `@typescript-eslint/parameter-properties` enforces this (`npm run lint`)
- Human MR **comments** and **label/status** updates do not create `merge_request_event` pipelines; child projects need the webhook relay (`relay/`, **kit-relay** at https://relay.slopkit.dev) + `KIT_WEBHOOK_URL` (ensure-webhook on sync-push); relay stamps `next::<role>` then creates an MR pipeline for notes and kit/status label updates (never a second pipeline on open/reopen — GitLab’s native MR pipeline already runs); jobs prefer `next::`, else kit/status defaults; agent-run clears `next::`; `kit:sync-webhook` is for issue sync only; preflight re-runs after human notes or status/kit label changes
- `gitlab-overlay/` merges custom CE view partials onto `app/views` (ConfigMap/Helm init, or `scripts/kit-overlay-live.sh` for live pods): Design approval in `shared/issuable/sidebar_weight`, Agents transcripts in MR reports tab/pane slots
- Per-agent `kit-*` users and personas live in `src/agents/identities.ts` (DiceBear Micah fully pinned avatars with light backgrounds, no seed); group CI vars `KIT_TOKEN_<ROLE>` must not be protected so MR branches receive them; agent jobs prefer that PAT over the shared bot token
- Group-scoped memory wiki is a GitLab project (`kit-memory` / `KIT_MEMORY_GROUP`+`KIT_MEMORY_PROJECT`): shared + per-role markdown, auto timeline, `memory_*` tools; start-of-run digest injects trimmed indexes plus last ~5 timeline lines; auto-create on first write; distinct from Flue MR-scoped persistent state
