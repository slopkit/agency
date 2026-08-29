# SlopKit Agency: Flue-based agentic GitLab loop

Date: 2026-08-29  
Status: approved for implementation planning  
Repo today: `gitlab-agency` (migrating under SlopKit umbrella/org)

## Problem

The current stack (Deno, OpenCode, Handlebars agent prompts, clone server) is bespoke and hard to extend. We need a Node + Flue runtime, a reusable GitLab CI component, hybrid filesystem ↔ GitLab sync, and a clear multi-agent loop that local tools (Cursor, Claude, OpenCode) and CI agents can share.

## Goals

- Primary complexity lives in this repository; child projects `include:` a CI template/component and customize under `.slopkit/`.
- Replace OpenCode + Handlebars agent templating/running with Flue (`flue run` in GitLab CI, no HTTP deploy required for v1).
- Migrate runtime to **Node 26**; drop the clone server; agents use Flue `local()` on the CI checkout.
- Bidirectional sync: `.slopkit/` plans and GitLab issues/MRs (including conversation threads).
- Document the hybrid local + CI workflow in canonical `AGENTS.md` (and project overlays).
- Role-scoped GitLab tools (no unrestricted `glab` for mutations).
- Hard guardrails on review/test loops (budget from MR history API).

## Non-goals (v1)

- Exposing `flue.config.ts` to child projects.
- Keeping Deno, OpenCode harness, or the repo-clone server as the agent runtime.
- Straight port of the old epic/task prompt files without redesigning around Flue agents/skills/tools.

## Architecture

### Approach

Publish:

1. An npm package (working name `@slopkit/agency`) — Flue agents, skills, role-scoped GitLab tools, sync engine, canonical `AGENTS.md`.
2. A GitLab CI/CD component — jobs children import.
3. A small webhook relay — GitLab events → pipeline trigger variables (no agent logic in the relay).

Child repos keep normal app code at the root. All kit state and config live under `.slopkit/`.

### Configuration

- Children configure via **`.slopkit/config.ts`** only.
- That config wraps Flue and holds SlopKit-specific options (model override, enabled agents, sync policy, preview/testing flags).
- Agency loads `.slopkit/config.ts` and drives Flue internally. Do not ship or require `flue.config.ts` in child repos.

### Model

- Resolution order: **hardcoded default** `deepseek/deepseek-v4-flash` → **`FLUE_MODEL` env** → **`.slopkit/config.ts` `model`** → **optional per-agent override**.
- Globals (default + env + project config) apply first; individual agents may still override when configured.
- Provider secrets accordingly (`DEEPSEEK_API_KEY` or the key for the chosen provider).

### Runtime / sandbox

- Node 26.
- Flue `local()` against the job checkout; pass secrets explicitly via `local({ env: { ... } })`.
- No clone server.

### Override / extension root

Everything agentic for a child project lives under:

```text
.slopkit/
  config.ts
  AGENTS.md              # optional project overlay
  agents/                # optional agent module overrides/additions
  skills/                # optional skills
  specs/
  plans/
```

Resolution: `.slopkit/` overrides package defaults. Agency owns the defaults.

## On-disk layout

```text
.slopkit/
  config.ts
  AGENTS.md
  agents/
  skills/
  specs/
    <slug>/
      SPEC.md
      notes.md
  plans/
    milestones/
      M-<nnn>-<slug>.md
    epics/
      E-<nnn>-<slug>/
        EPIC.md
        notes.md
        tasks/
          T-<nnn>-<slug>/
            TASK.md
            notes.md
            execution.md    # optional
```

Frontmatter binds files to GitLab (`gitlab_iid`, `mr_iid`, `web_url`, `synced_at`, status). Issue/MR descriptions and note threads mirror into these files (and the reverse on sync).

## Agents and lifecycle

### Scaffolder

- Triggers: local chat, creating an issue, or committing a spec under `.slopkit/specs/`.
- Opens an MR labeled `kit::spec`; iterates with the user (repo context + scope questions).
- When the spec MR carries `status::ready` and is **merged**, a post-merge job runs Scaffolder’s split step: write milestones/epics/tasks under `.slopkit/plans/` onto **main**.
- CI then opens **draft** MRs labeled `kit::epic` / `kit::task` for Planner.

### Planner

- Picks up draft epic/task MRs.
- Deepens the plan on that MR’s plan file; confirms execution path with the user.
- User or Planner (when asked by the user) marks the work **ready** (`status::ready`).

### Developer

- Implements on the **same branch/MR** as the plan.
- Sets `status::in-progress` while working.
- When done: `status::ready-for-review` and undrafts the MR.

### Reviewer

- Runs when MR is `status::ready-for-review`.
- **Request changes** or **approve**.
- Mandatory comments must be addressed; optional comments may remain on approve.
- On request-changes → Developer fixes → must set `status::ready-for-review` again.
- On approve, Developer may still fix optional items, but must re-enter `status::ready-for-review` for another Reviewer round.

### Tester

- If preview environments are configured: runs after preview deploy (`status::testing`).
- Verifies against plan + epic + task.
- May **request fixes** → Developer → Reviewer again → Tester again.
- Loop ends only when Tester sets **`status::deploy-approved`**.

## Labels and statuses

### Type labels

| Label | Use |
|--------|-----|
| `kit::spec` | Spec MR |
| `kit::epic` | Epic MR |
| `kit::task` | Task MR |

### Status labels and state machine

Statuses are a **finite state machine**. Agents never pick an arbitrary label: they call `setStatus(to)` through a **role-scoped tool** built by a factory. The factory encodes the agent role, validates transitions against the machine, and puts **only that role’s legal transitions** in the tool description.

| Label | Meaning |
|--------|---------|
| `status::draft` | Spec/plan being drafted |
| `status::ready` | Plan/spec ready for next stage |
| `status::in-progress` | Developer implementing |
| `status::ready-for-review` | Awaiting Reviewer |
| `status::changes-requested` | Reviewer or Tester asked for fixes |
| `status::approved` | Reviewer approved (not Tester) |
| `status::testing` | Preview / Tester verification |
| `status::deploy-approved` | Tester approved for deploy (terminal success) |
| `status::blocked` | Hard stop / budget / failure (human unblocks) |

**Allowed transitions** `(from → to)`, **roles**, and **side effects** (applied in the same `setStatus` call — agents do not call separate draft/review tools):

| From | To | Roles | Side effects |
|------|-----|--------|----------------|
| `draft` | `ready` | scaffolder, planner | keep/ensure MR is **draft** (planning MRs stay draft until implementation handoff) |
| `ready` | `in-progress` | developer | — |
| `in-progress` | `ready-for-review` | developer | **undraft** MR (ready for human/Reviewer visibility) |
| `ready-for-review` | `changes-requested` | reviewer | GitLab MR **request changes** (review) |
| `ready-for-review` | `approved` | reviewer | GitLab MR **approve** |
| `changes-requested` | `in-progress` | developer | — |
| `changes-requested` | `ready-for-review` | developer | ensure undrafted; clear “needs re-review” path for Reviewer |
| `approved` | `testing` | tester (or CI preview hook) | — |
| `approved` | `deploy-approved` | tester (no preview envs) | — |
| `testing` | `changes-requested` | tester | optional note; no Reviewer approve |
| `testing` | `deploy-approved` | tester | — |
| *(any non-blocked)* | `blocked` | any agent role | post summary note; do not approve/merge |
| `blocked` | *(human-chosen)* | **human only** | agents cannot leave `blocked` |

Happy path (task MR):  
`draft → ready → in-progress → ready-for-review → approved → testing → deploy-approved`  
(with loops via `changes-requested`).

**Tool factory:** `createSetStatusTool(role)` returns one Flue tool whose description enumerates only transitions allowed for `role` **including their side effects**. On call: read current status → reject if `(current → to)` invalid for role → apply label change **and** side effects atomically via shared `setStatus`. No separate `undraft` / `approve` / `requestChanges` tools for agents.

## Guardrails

### Review/test round budget

- Max **5** review/test cycle rounds per work item window.
- **Do not** store a file counter as source of truth.
- Tools call GitLab MR label/event **history API** and count cycle-relevant status appearances (e.g. entries into `ready-for-review`, `testing`, `changes-requested` — exact event set fixed in implementation).
- Count **only since the last `status::blocked`**.
- If count ≥ 5 and not `status::deploy-approved`: refuse further Developer/Reviewer/Tester advances; set `status::blocked`; post summary.
- Agents are informed of the limit in `AGENTS.md`; enforcement is API history + tools.

### Human unblock

- Human clears/replaces `status::blocked` and sets the next `status::*`.
- Agents resume from **that** status; a new 5-round window starts after the latest `blocked`.
- Agent tools cannot clear `blocked` or bypass the budget check.

### Role-scoped tools (no full GitLab CLI for mutations)

Agents must not use unrestricted GitLab CLI for writes. Status + draft + review are **one workflow**: `setStatus` / `createSetStatusTool(role)` applies label transition **and** side effects (undraft, GitLab approve / request-changes) together. Agents never call undraft/approve as separate tools.

| Agent | Allowed (examples) | Denied (examples) |
|--------|--------------------|-------------------|
| Scaffolder | Spec MR create/update, `draft→ready`, write plans after ready merge, open draft epic/task MRs | Review approve, deploy-approve, leave `blocked` |
| Planner | Edit plan files, comment, `draft→ready` | Approve, deploy-approve |
| Developer | Push on own MR, status transitions for developer (incl. undraft side effect on `→ready-for-review`) | Approve, deploy-approve, leave `blocked` |
| Reviewer | Comment + `→changes-requested` / `→approved` (review side effects included) | `deploy-approved`, merge, leave `blocked` |
| Tester | Comment + testing/deploy transitions (`→changes-requested` does **not** GitLab-approve) | `approved` (review), merge, leave `blocked` |

Read-only repo inspection via sandbox may remain; GitLab mutations go only through these tools.

## Sync and webhooks

### Dual path

1. **CI on push/MR** (`kit:sync-push`): filesystem → GitLab (upsert issues/MRs/descriptions from `.slopkit/`).
2. **Webhook → trigger pipeline** (`kit:sync-webhook`): GitLab → filesystem (descriptions + notes). On drift with divergent local work, open a **sync MR** rather than force-overwrite.

### Relay

Webhook relay receives issue/MR/note events and triggers the child pipeline with typed variables (e.g. `KIT_EVENT`, `KIT_IID`, `KIT_MR_IID`, `KIT_ACTION`). No agent logic in the relay.

## CI component

Children:

```yaml
include:
  - component: <host>/<slopkit-group>/agency/agentic@<version>
    inputs:
      # optional model override, etc.
```

### Jobs (names)

| Job | Role |
|-----|------|
| `kit:sync-push` | fs → GitLab |
| `kit:sync-webhook` | GitLab → fs (triggered) |
| `kit:agent:scaffolder` | Scaffolder |
| `kit:agent:planner` | Planner |
| `kit:agent:developer` | Developer |
| `kit:agent:reviewer` | Reviewer |
| `kit:agent:tester` | Tester |

Image/runtime: Node 26, install `@slopkit/agency`, `local()` sandbox, secrets from CI variables.

## Errors and observability

- Tool/API failures: bounded retry; then MR note + `status::blocked` with summary.
- Agent questions: structured MR notes; resume on human reply (webhook + durable Flue conversation id).
- Sync conflicts: sync MR preferred over destructive overwrite.
- Jobs log role, MR IID, conversation id, budget count from history API, and tool calls.
- Block / deploy-approved notes link to `.slopkit/` plan paths.

## Migration from current gitlab-agency

Remove or replace:

- Deno as the agency runtime
- OpenCode SDK harness and `OPENCODE_*` as the agent runner
- Handlebars `agents/*.md` prompt pipeline as the primary instruction system
- `scripts/repo-clone-server.ts` / clone-client remote workspace path

Keep (reshape as needed):

- GitLab API competence (become role tools + sync)
- Idea of plan files + MRs as the collaboration surface (moved under `.slopkit/`, new agent roles)
- Project template concept → thin child + CI component include

## Testing strategy (high level)

- Unit tests for sync mapping, status parsing, and round-budget counting from fixture MR histories (including “since last blocked”).
- Tool ACL tests: each role can only call allowed operations.
- Integration test against `gitlab.techtailors.net` / SlopKit group (token-scoped): scaffold → plan → mock implement path as CI allows.
- Component smoke: child fixture `include:`s component and runs sync + one agent job dry-run where keys allow.

## Open implementation details (decide during planning)

- Exact npm package and GitLab component paths under the SlopKit group.
- Exact MR history events that increment the round budget.
- Whether epic MRs are planning-only or also carry implementation (task MRs are the implement unit per this design).
- Preview-environment detection config shape in `.slopkit/config.ts`.
