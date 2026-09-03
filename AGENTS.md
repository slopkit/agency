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
include `templates/gitlab-ci/agentic.yml` (sync only) and need `GITLAB_TOKEN` plus a model provider
key on the worker side.

---

# SlopKit Agentic Workflow

This repo is the `@slopkit/agency` package: Flue agents, a GitLab CI sync template, and the
kit-relay → worker path that actually runs agents.

## Hybrid local ↔ GitLab

- All agentic files live under **`.slopkit/`** (config, specs, plans, notes, optional agent/skill overlays).
- Edit plans and code locally with Cursor / Claude / OpenCode.
- **Push** → `kit:sync-push` updates GitLab issues/MRs from the filesystem.
- **GitLab comments/description edits** → webhook → `kit:sync-webhook` writes back into `.slopkit/` (sync MR on conflict).
- Conversations are mirrored in `notes.md` beside each work item.

## Agents

Agents do **not** run as CI jobs. Webhooks hit **kit-relay** (https://relay.slopkit.dev), which
enqueues work; **kit-agent-worker** claims jobs and runs Flue in devenv sandboxes.

| Agent | Role |
|--------|------|
| Scaffolder | Size specs; tiny → one `kit::task`; larger → epics then tasks on epic merge; refine `kit::spec` MRs |
| Planner | Deepen draft `kit::epic` / `kit::task` plans |
| Developer | Implement on the plan MR; ready-for-review |
| Reviewer | Request changes or approve |
| Tester | Preview verify; request fixes or deploy-approve |

Dispatch comes from MR **kit/status** labels, optional `@kit-*` mentions, and the previous note's
agent when that differs. No `next::` labels.

**Staged split on merge:** `kit::spec` merge → scaffolder `split` (epics, or one task if tiny).
`kit::epic` merge → scaffolder `epic-split` (tasks for that epic). Then planners/developers on the
task MRs.

Status is a **state machine**. Agents call **`mr_set_status` only** (role-scoped). That one call also undrafts / GitLab-approves / requests-changes as side effects. Do not use raw `glab` for mutations.

**Round budget:** max 5 review/test cycle label events since the last `status::blocked` (from MR history API). At the cap, go to `blocked`. Only a human leaves `blocked`.

## Layout

```text
.slopkit/
  config.ts
  specs/<slug>/SPEC.md
  plans/milestones|epics|...
  agents/   # optional overlays
  skills/   # optional overlays
layers/agency/          # Rig layer (this repo): secrets, network, @slopkit/agency
agents/<role>/          # role agent flakes; stack flue + git + unslop + agency
                          # CI downloads `rig` and publishes repo.slopkit.dev/agency-<role>
```

Model: hardcoded default → `FLUE_MODEL` → `.slopkit/config.ts` → optional per-agent override.

## Learned User Preferences

- Prefer agency-owned complexity: this repo publishes the CI template/component; child projects `include:` it and override locally
- Prefer the Rig `agency` layer to live in this repo (`layers/agency` + `kitLayers.agency`), not slopkit-rig; role flakes import Rig's `flue`/`git`/`unslop` and the local agency layer
- Prefer Flue on relay workers only (hard cutover — no `kit:agent:*` jobs and no dual-run/migration); CI stays sync/package/deploy
- Agent model: hardcoded default `deepseek/deepseek-v4-flash`, then `FLUE_MODEL` / `.slopkit/config.ts`, then optional per-agent override
- Prefer hybrid sync via CI (push/MR) and webhooks: filesystem plans and GitLab issues/MRs (including conversation threads) stay in sync both ways; document the workflow in AGENTS.md
- Prefer a single `.slopkit/` tree for all agentic project files (plans, issue/MR mirrors, agents, skills, AGENTS.md, config.ts), not scattered `plans/` / `src/agents` / `.agents` / root paths
- Prefer SlopKit-owned `.slopkit/config.ts` that wraps Flue; do not expose `flue.config.ts` to child projects
- Prefer custom GitLab UI via CE `app/views` overlays only; do not override GitLab core or flip CE onto EE paths
- Prefer upstream agent skills with only minimal SlopKit-setup edits; commit pristine copies before adaptations when reviewable diffs matter; mount `unslop` on all agents for human-facing notes and artifacts
- Prefer per-agent GitLab identities (`kit-*` users with named personas) so agents comment and act as themselves, not a shared CI bot
- Prefer webhook → Postgres queue enqueue (always the kit/status-derived role, plus `@kit-*` mention and previous-note agent when they differ); never stamp `next::` or rely on custom CI variables on Create MR pipeline
- Prefer manual `kit:ensure-agent-identities` / `kit:ensure-agent-members` on the default branch only (never auto on every pipeline)
- Prefer public docs to pitch self-host, open-source, and BYOK (any provider/model); never name a hosted relay — everyone self-hosts acceptor and workers

## Learned Workspace Facts

- This project is migrating under the SlopKit umbrella/org; child customization root is `.slopkit/`; public site lives in `slopkit/agency-website` (`agency.slopkit.dev`)
- Agentic runtime is Node + Flue on **kit-agent-worker** (`local()` in the sandbox checkout); **kit-relay** accepts webhooks and enqueues Postgres `kit_agent_jobs`; plans/labels/MR shapes follow Flue primitives (skills/tools/AGENTS.md) rather than a straight OpenCode port
- Local Node 26 comes from devenv (`devenv.nix` / `devenv shell`)
- Package and integration CI jobs pin to the discworld nix shell runner for faster execution; default-branch integration tests run separately from relay deployment, then wait for relay on master
- Flue session/state and the agent job queue persist in Postgres (db-operator / kubenix `slopkit-agency`); discworld reaches it via system `kubectl-postgres-tunnel` on `127.0.0.1:5432`; in-cluster relay/worker must use the cluster Postgres service (do not point them at the tunnel URL); do not expose Postgres on the LAN
- Workers run preflight before Flue: skip when this role already succeeded (real run) or is in-flight unless a human changed `status::*`/`kit::*` labels or commented since; re-runs get MR notes/commits/labels in the message; split / epic-split ignore the refine-success latch
- Spec→epic→task is staged on merge webhooks (worker modes `split` / `epic-split`), not a default-branch CI split job; tools `spec_split_to_plans` + `mr_open_draft` write plans and open draft MRs; all agents use real `mr_comment`
- CLIs run under Node `--experimental-strip-types` (strip-only): no constructor parameter properties; ESLint `@typescript-eslint/parameter-properties` enforces this (`npm run lint`)
- Human MR **comments** and **label/status** updates do not create agent MR pipelines; child projects need the webhook relay (`relay/`, **kit-relay** at https://relay.slopkit.dev) + `KIT_WEBHOOK_URL` (ensure-webhook on sync-push); relay enqueues jobs for notes, kit/status updates, and spec/epic merges (never a second pipeline on open/reopen for agents — GitLab’s native MR pipeline still runs sync); `kit:sync-webhook` is for issue sync only
- `gitlab-overlay/` merges custom CE view partials onto `app/views` (ConfigMap/Helm init, or `scripts/kit-overlay-live.sh` for live pods): Design approval in `shared/issuable/sidebar_weight`, Agents transcripts in MR reports tab/pane slots
- Per-agent `kit-*` users and personas live in `src/agents/identities.ts` (DiceBear Micah fully pinned avatars with light backgrounds, no seed); group CI vars `KIT_TOKEN_<ROLE>` must not be protected so workers receive them; workers prefer that PAT over the shared bot token
- Per `(project, MR, role)` devenv sandbox on the worker 50Gi PVC (`/var/lib/kit-agent`): full clone (not worktrees), that role’s group-memory-wiki view, and `data/`; sleep keeps disk and leaves devenv up; wipe on MR merge/close; reopen prepends a cold-start explanation. SecretSpec (`provider: env`); include the source project’s devenv by default (disable globally or per-role); compose via devenv imports. `deploy-worker.nix` must not set resource requests/limits; Nix cache is `file://` on the PVC (`KIT_NIX_CACHE`), not Cachix. Group wiki (`kit-memory` / `memory_*` tools, start-of-run digest) is distinct from Flue MR-scoped session state.
