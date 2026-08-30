# Relay-hosted agents, devenv sandboxes, staged Spec → epic → tasks

Date: 2026-08-30  
Status: approved for implementation planning  
Repo: `dev-agency/gitlab-agency` (`@slopkit/agency`)

## Problem

1. **Awkward dispatch** — Agents run only as ephemeral `kit:agent:*` CI jobs. The relay stamps `next::<role>` and creates MR pipelines because GitLab CE does not attach custom variables on create-MR-pipeline. That is slow, hard to reason about, and couples agent latency to runner queues.

2. **Premature fan-out** — On `kit::spec` merge, split opens epic **and** task MRs in one shot. Small website-scale work became many MRs; epics have no merge→task spawn path.

3. **No durable agent workspace** — Each CI job gets a fresh checkout. There is no warm devenv, no per-agent disk, and no lifecycle for wipe/reopen.

## Goals

- Relay **accepts webhooks**; **separate workers** run Flue agents (no `kit:agent:*` for agent execution).
- Drop **`next::`** entirely. Dispatch from **MR kit/status state** plus optional **@kit-\* mentions**.
- Per-agent sandboxes on a **50Gi PVC**, keyed by `(project, MR, role)`, built with **devenv** (composable imports), **SecretSpec** for secrets, **warm env while awake**, **local Nix file cache** on the PVC.
- If the child repo has devenv, **import it by default**; allow **global and per-role disable** in `.slopkit/config.ts`.
- Staged planning: **Spec merge → epics** (tiny → one task); **Epic merge → tasks**; then task work.
- On MR **merged/closed**, wipe that MR’s sandboxes. On **reopen**, cold start and explain the wipe in the next prompt.
- Keep CI for sync, package, deploy, and tests — not for agent loops.

## Non-goals

- Keeping `kit:agent:*` as a fallback runner.
- Shared git worktrees across roles on one clone (roles need isolated full clones).
- In-process Flue inside the tiny webhook acceptor pod.
- Requiring every child project to adopt devenv (optional import only).

## Decisions (locked)

| Topic | Choice |
|--------|--------|
| Worker topology | Acceptor + separate agent workers |
| Mention vs state | Always enqueue **state-derived** role; also enqueue a **@mentioned** role and/or the **previous note’s agent** when those differ from state (and from each other) |
| Labels | No `next::`; kit/status still describe MR state for derivation |
| Sandbox key | `(projectId, mrIid, role)` |
| Clone model | Full clone per agent sandbox |
| Sleep vs wipe | Sleep = stop process, keep disk; wipe = MR merged or closed |
| Tiny specs | Spec merge → one `kit::task` (no epic) |
| Split trigger | Merge webhook → scaffolder modes on workers (not default-branch CI split job) |
| CI agents | Remove `kit:agent:*` and `kit:spec:split` agent runners |
| Env tooling | devenv + imports + SecretSpec + Nix cache |
| Project devenv | Import by default; disable globally or per-role |

## Architecture

### Approach

**Webhook acceptor + agent worker pool + PVC sandboxes.**

```text
GitLab webhook
    → kit-relay acceptor (HTTP, enqueue only)
        → queue job { projectId, mrIid, mrId, role, message, reason, mode? }
            → agent worker
                → wake/ensure sandbox on PVC
                → devenv (already up if awake)
                → flue run --id kit-mr-{mrId}-{role}[(-split|-epic-split)]
```

### Components

| Piece | Role |
|--------|------|
| **Acceptor** | Today’s relay surface: validate webhook, ignore bots/`kit-*` authors, resolve roles, enqueue. No Flue, no Nix. |
| **Queue** | Durable enough not to drop jobs on pod restart (implementation choice: DB table, NATS, or Redis — pick during planning; must support per-`(project,mr,role)` serialization). |
| **Workers** | Claim jobs; manage sandbox lifecycle; run devenv + Flue; post via role PATs. |
| **PVC** | 50Gi shared by workers for `/var/lib/kit-agent/...`. |
| **Postgres** | Existing Flue session state (`FLUE_DATABASE_URL`) unchanged. |
| **CI** | `kit:sync-*`, package/tests, Push deploy; webhook ensure still registers the acceptor URL. |

## Dispatch

### Role resolution

1. **State-derived role** — same mapping spirit as today’s `roleFromLabels` / identities, driven by `kit::*` + `status::*` (and merge events for split modes). No `next::`.
2. **Mentioned role** — parse note body for `@kit-scaffolder`, `@kit-planner`, `@kit-developer`, `@kit-reviewer`, `@kit-tester` (and stable aliases if any). Map username → role via `identities.ts`.
3. **Previous-agent role** — look at the latest MR note **before** this event (skip system notes). If its author is a `kit-*` agent identity, map to that role.
4. **Enqueue rules** (dedupe by role — at most one job per role per event)
   - Always enqueue **state-derived** when one exists for the event.
   - If a **mentioned** role exists and differs from roles already queued → also enqueue it.
   - If a **previous-agent** role exists and differs from roles already queued (i.e. last note was from a different agent than state and/or mention) → also enqueue it, so that agent sees the human follow-up / handoff.
   - Human notes with no state role, no mention, and no previous kit agent → no agent job (issue sync may still run).
   - Label-only updates: state-derived only (no mention, no previous-agent fan-out unless we later choose otherwise — default **no**).

### Events

| Event | Behavior |
|--------|----------|
| Human MR note | State + optional mention + optional previous-agent (if last note was a different `kit-*`); message = note body (+ context). |
| kit/status label update | State-derived only (no mention). |
| MR merged (`kit::spec`) | Scaffolder `split` (epics only / tiny task). |
| MR merged (`kit::epic`) | Scaffolder `epic-split` (tasks for that epic). |
| MR closed or merged (any) | **Shutdown wipe** for all roles under that MR (after split jobs if merge was spec/epic). |
| MR reopen | Next agent wake is cold start; prompt explains prior wipe. |
| Issue note/update | Sync path only (unless later product wants issue-scoped agents). |

### Loop guards

- Ignore notes from bots and `kit-*` usernames (same as today).
- Ignore system notes.
- Do not create GitLab MR pipelines for agent dispatch.
- Remove `next::` stamp/clear from acceptor and `agent-run`.

### Preflight

Port CI preflight semantics into the worker: skip if this role already succeeded (real run) or is in-flight on the MR unless human kit/status/note activity since. Split / epic-split modes ignore the refine-success latch (same as today’s split).

## Sandbox

### Layout

```text
/var/lib/kit-agent/{projectId}/{mrIid}/{role}/
  devenv.yaml       # generated: imports + secretspec
  devenv.nix        # thin local overlay
  secretspec.toml   # declared secrets (no values)
  repo/             # full git clone of project; MR source branch
  wiki/             # this role’s view of group memory wiki
  data/             # reserved for future agent-local state
```

### devenv composition

Use [devenv imports](https://devenv.sh/composing-using-imports/).

Agency ships (in image / package path workers mount):

- `agent-devenv/common/` — Node 26, git, glab, flue-related CLIs, shared `enterShell`
- `agent-devenv/roles/<role>/` — role-specific packages/env

Per-sandbox `devenv.yaml` import order:

1. Agency `common`
2. Agency `roles/<role>`
3. **Child project devenv** (if present and not disabled)
4. Sandbox-local overlay (paths, `repo/` cwd helpers)

### Project devenv include / disable

Default: if the cloned project has `devenv.yaml` / `devenv.nix` at repo root (or documented path), import it.

`.slopkit/config.ts` (names indicative):

```ts
agentDevenv: {
  includeProject: true, // global default
  roles?: {
    developer?: { includeProject?: boolean };
    // …per role
  };
}
```

Per-role override wins over global. Missing project devenv → skip import (not an error).

### SecretSpec

- Enable devenv [SecretSpec integration](https://devenv.sh/integrations/secretspec/).
- Agency base `secretspec.toml` declares required secrets (role token, model provider key, `FLUE_DATABASE_URL`, GitLab host-related values as needed).
- Worker provides values via a server-side provider (e.g. `env` / dotenv from a mounted Secret), **not** developer keyring.
- Agents consume secrets through the devenv environment; do not bake secrets into PVC files that survive careless copies.

### Warm env vs sleep

- **Awake:** long-lived devenv process for that sandbox (`devenv up` or equivalent persistent shell). Webhooks send work into the running env — no cold `devenv shell` per note.
- **Sleep:** stop the devenv/agent process; **keep** PVC tree and Nix store hits.
- **Wake:** start devenv again; `git -C repo fetch` + checkout current MR head; refresh wiki view. Reuse existing clone when present.

### Nix cache

- Workers configured with a **local Nix file binary cache** on the PVC (`KIT_NIX_CACHE`, `file://` substituter + post-build-hook) so common/role/project imports substitute instead of rebuilding. Do not use Cachix.
- Log cache misses; prefer fail-soft with visibility over silent multi-hour builds on the webhook path.

### Shutdown wipe

- On MR **merged** or **closed**: delete `/var/lib/kit-agent/{projectId}/{mrIid}/` (all roles).
- Spec/epic **merge** runs split **before** wipe of sandboxes that still need the merged tree, or run split from a short-lived checkout of default branch — implementation must not delete the workspace mid-split. Preferred: split jobs use default-branch view / fresh ephemeral context for writing plans to main via API, while implementation sandboxes for the **merged** MR are wiped after.
- **Reopen:** next wake creates a new sandbox; first `--message` includes a clear note that the previous workspace was removed because the MR was closed or merged.

## Staged planning

| Stage | Trigger | Output |
|--------|---------|--------|
| Spec refine | draft `kit::spec` + human notes | SPEC.md + Delivery shape |
| Spec split | `kit::spec` merged | milestones (files only, optional); **epic** draft MRs; **or** one **task** if tiny |
| Epic refine | draft `kit::epic` | deepen epic plan |
| Epic split | `kit::epic` merged | **task** plans + draft `kit::task` MRs |
| Task refine / implement | `kit::task` | Planner → Developer → Reviewer → Tester |

Right-sizing rules from the prior harness change remain: prefer fewer MRs; no single-child epics; no verify-only tasks; no per-file fan-out.

Update: scaffolding / to-tickets / split tool descriptions / modes so **spec-split never opens tasks** except the tiny single-task path; **epic-split** opens tasks only.

## CI / template changes

**Hard replace** — no dual-run, feature flag, or CI-agent fallback. When this ships, the old pipeline-dispatch mode is gone.

Remove:

- `kit:agent:*` jobs
- `kit:spec:split` CI entry (logic moves to merge webhook → worker)
- `next::` documentation and clearing in agent-run / relay

Keep:

- `kit:sync-push` / `kit:sync-webhook` (issue sync)
- Package/type/test jobs
- Push / deploy
- `ensure-webhook` pointing at acceptor

Child `agentic.yml` becomes thin: sync + webhook registration. Update `AGENTS.md`, `relay/README.md`, and template comments to match relay-hosted agents only.

## Deploy

| Resource | Notes |
|----------|--------|
| Acceptor Deployment | Small CPU/RAM (current relay class) |
| Worker Deployment | Nix + devenv; more CPU/RAM; scale replicas as needed |
| PVC | 50Gi for `/var/lib/kit-agent` |
| Secrets | Worker: SecretSpec provider inputs; acceptor: GitLab webhook token + enqueue credentials only |

Domain remains `relay.slopkit.dev` for the acceptor (or split DNS later if workers need a private endpoint only).

## Conversation identity

Keep Flue `--id` as `kit-mr-{globalMrId}-{role}` with mode suffixes (`-split`, `-epic-split`) so history persists across wakes while the MR lives. Wipe of PVC does **not** wipe Postgres Flue state; cold-start prompt still explains **disk** wipe, not conversation loss (unless we later choose to reset conversation on reopen — default: keep Flue history, explain disk only).

## Risks

- **Nix/devenv cold start** on first wake per role — mitigate with cache and keeping env up while awake.
- **PVC fill** — wipe on close/merge; monitor usage; optional idle TTL later (out of scope unless needed).
- **SecretSpec provider on servers** — must be explicit in deploy (env/dotenv from K8s Secret).
- **Project devenv conflicts** with agency common — import order and allow disable per role.
- **Split vs wipe ordering** on merge — must be specified in implementation plan tests.

## Out of scope (this design)

- Debugger role runtime wiring.
- Issue-scoped coding agents.
- Automatic idle disk TTL beyond merge/close wipe.
- Changing Flue Postgres schema.

## Spec self-review

- Placeholders: none intentional; queue backend left as planning choice.
- Contradictions: CI agents removed vs sync CI kept — clarified. Wipe vs merge-split ordering — called out as implementation constraint.
- Ambiguity: exact queue product and exact `devenv up` vs persistent shell — deferred to plan with acceptance “warm env, no per-webhook devenv rebuild.”
- Scope: matches approved conversation (dispatch, workers, devenv/secretspec/cache/project import, staged split, PVC lifecycle).
