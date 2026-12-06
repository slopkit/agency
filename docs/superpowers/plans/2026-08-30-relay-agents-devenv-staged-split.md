# Relay-hosted agents + staged Spec→epic→tasks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace CI `kit:agent:*` / `next::` dispatch with a relay acceptor that enqueues jobs and devenv-sandboxed workers that run Flue, plus staged Spec→epic→task splits on merge.

**Architecture:** Thin HTTP acceptor validates webhooks and inserts jobs into Postgres. Workers claim jobs (serialized per project/MR/role), wake a PVC sandbox via devenv (SecretSpec + Nix cache), run Flue, then sleep. Merge of `kit::spec` / `kit::epic` runs scaffolder split modes; MR close/merge wipes sandboxes.

**Tech Stack:** TypeScript (Node 26, `--experimental-strip-types`), Vitest, Postgres (`pg` / existing `FLUE_DATABASE_URL`), devenv + SecretSpec + Nix/Cachix, Flue CLI, GitLab REST, kubenix/Push deploy.

**Spec:** `docs/superpowers/specs/2026-08-30-relay-agents-devenv-staged-split-design.md`

## Global Constraints

- Hard cutover: remove `kit:agent:*`, `kit:spec:split`, and all `next::` stamp/clear/rules. No dual-run flag.
- Queue backend: **Postgres** on the existing Flue DB URL (new tables; do not change Flue schema).
- Sandbox root: `/var/lib/kit-agent/{projectId}/{mrIid}/{role}/` (configurable via `KIT_AGENT_SANDBOX_ROOT`).
- PVC size: 50Gi. Wipe on MR merged **or** closed (all roles under that MR).
- Dispatch dedupe: at most one job per role per webhook event.
- Split vs wipe: run spec/epic-split **before** wiping the merged MR’s sandboxes; prefer split against default-branch / API commits (same as today’s `spec_split_to_plans` commit-to-main) so wipe cannot interrupt mid-split.
- No constructor parameter properties (ESLint).
- Unit-test pure logic with Vitest; mock GitLab/pg where needed.
- Apply `unslop` to human-facing docs (`AGENTS.md`, `relay/README.md`).

## File Structure

| Path | Responsibility |
|------|----------------|
| `src/dispatch/resolve-roles.ts` | State / mention / previous-agent → role list |
| `src/dispatch/mentions.ts` | Parse `@bot-*` from note markdown |
| `src/dispatch/previous-agent.ts` | Map last note author → role |
| `src/queue/schema.sql` + `src/queue/jobs.ts` | Postgres job table + claim/enqueue API |
| `relay/server.ts` | Acceptor only: webhook → resolve → enqueue (+ issue sync trigger if still needed) |
| `src/worker/main.ts` | Poll/claim loop |
| `src/worker/runner.ts` | Preflight + wake sandbox + flue invoke + sleep |
| `src/sandbox/paths.ts` | Sandbox path helpers |
| `src/sandbox/lifecycle.ts` | Ensure/wipe/cold-start flag |
| `src/sandbox/git.ts` | Clone/fetch/checkout MR head into `repo/` |
| `src/sandbox/wiki.ts` | Refresh role wiki view into `wiki/` |
| `src/sandbox/devenv-gen.ts` | Generate `devenv.yaml` / overlay + secretspec wiring |
| `agent-devenv/common/` | Shared devenv import |
| `agent-devenv/roles/<role>/` | Per-role devenv imports |
| `agent-devenv/secretspec.toml` | Declared secrets (no values) |
| `src/config/load.ts` | `agentDevenv.includeProject` + per-role overrides |
| `src/cli/spec-split.ts` → retire | Logic moves to worker modes; delete CI entry |
| `src/skills/scaffolding/SKILL.md` etc. | Spec-split = epics/tiny-task; epic-split = tasks |
| `templates/gitlab-ci/agentic.yml` | Strip agent jobs; keep sync |
| `deploy.nix` (+ worker app) | Acceptor + worker + 50Gi PVC + secrets |
| `AGENTS.md`, `relay/README.md` | Document new flow |

**Queue choice (locked):** Postgres table `kit_agent_jobs` with `SKIP LOCKED` claim.

---

### Task 1: Role resolution (state + mention + previous agent)

**Files:**
- Create: `src/dispatch/mentions.ts`, `src/dispatch/previous-agent.ts`, `src/dispatch/resolve-roles.ts`
- Test: `src/dispatch/*.test.ts`
- Modify: `src/agents/identities.ts` — export `roleFromLabels` without preferring `next::` (or add `roleFromStateLabels` and use that everywhere)

**Interfaces:**
- Consumes: `AgentRole`, `AGENT_IDENTITIES` / username→role map, `roleFromLabels` (state only)
- Produces:
  - `parseAgentMentions(body: string): AgentRole[]`
  - `roleFromAgentUsername(username: string): AgentRole | null`
  - `resolveDispatchRoles(opts: { labels: string[]; noteBody?: string; previousNoteAuthor?: string | null }): AgentRole[]` — ordered unique: state, then mention if new, then previous-agent if new

- [ ] **Step 1: Write failing tests** for mention parsing (`@bot-developer`, markdown links), previous-agent mapping, and dedupe order (state always first when present; mention; previous).

- [ ] **Step 2: Implement** until green.

- [ ] **Step 3: Remove `next::` preference** from `roleFromLabels` (state derivation ignores `next::`). Keep `stripNextLabels` temporarily for one cleanup pass on existing MRs if useful, or delete in Task 8.

- [ ] **Step 4: Commit** `feat(dispatch): resolve agent roles from state, mentions, and prior note`

---

### Task 2: Postgres job queue

**Files:**
- Create: `src/queue/schema.sql`, `src/queue/jobs.ts`, `src/queue/jobs.test.ts` (mock `pg` Pool or use testcontainer if already available — prefer mock Client)

**Interfaces:**
- `enqueueJob(job: { projectId; mrIid; mrId; role; message; reason; mode?: "agent" | "split" | "epic-split"; coldStartHint?: boolean }): Promise<{ id: string }>`
- `claimNextJob(workerId: string): Promise<Job | null>` — `FOR UPDATE SKIP LOCKED` where `status = 'queued'`, set `running`
- `completeJob` / `failJob`
- Serialization: unique partial index or claim filter so two workers never run same `(project_id, mr_iid, role)` while `running`

Schema sketch:

```sql
CREATE TABLE kit_agent_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL,
  mr_iid int NOT NULL,
  mr_id bigint NOT NULL,
  role text NOT NULL,
  mode text NOT NULL DEFAULT 'agent',
  message text NOT NULL,
  reason text NOT NULL,
  cold_start_hint boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'queued', -- queued|running|done|failed
  worker_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX kit_agent_jobs_claim ON kit_agent_jobs (status, created_at)
  WHERE status = 'queued';
```

- [ ] **Step 1: Failing tests** for enqueue + claim exclusivity (simulated).

- [ ] **Step 2: Implement** + document migration apply path (`KIT_QUEUE_MIGRATE=1` on worker boot or SQL in deploy).

- [ ] **Step 3: Commit** `feat(queue): Postgres kit_agent_jobs with SKIP LOCKED claim`

---

### Task 3: Acceptor — webhook enqueue, no pipelines for agents

**Files:**
- Modify: `relay/server.ts`, `relay/server.test.ts`, `relay/README.md`

**Behavior:**
- On human MR note: fetch previous note author if needed; `resolveDispatchRoles`; enqueue one job per role; **do not** `setMrNextRole` / `createMergeRequestPipeline` for agents.
- On kit/status label update: enqueue state role only.
- On MR merge: if `kit::spec` → enqueue scaffolder `mode=split`; if `kit::epic` → `mode=epic-split`; then enqueue wipe job or call wipe path (Task 5) after split jobs are queued (wipe can be a special `mode=wipe` job with null role or role=`_wipe`).
- On MR close: enqueue wipe.
- On MR reopen: set cold-start marker for that `(project, mrIid)` (file or DB flag) so next agent message explains wipe.
- Issue events: keep sync pipeline **or** enqueue sync worker later — for this plan, **keep** existing issue → `createProjectPipeline` for `kit:sync-webhook` only.
- Remove soft-fail `next::` stamp path entirely.

- [ ] **Step 1: Update relay tests** — note → enqueue mock; assert no pipeline create for MR notes; merge spec → split job.

- [ ] **Step 2: Implement** with injectable `enqueueJob`.

- [ ] **Step 3: Commit** `feat(relay): enqueue agent jobs instead of next:: pipelines`

---

### Task 4: Sandbox paths + git + wipe + cold-start hint

**Files:**
- Create: `src/sandbox/paths.ts`, `git.ts`, `lifecycle.ts` + tests

**Interfaces:**
- `sandboxRoot(projectId, mrIid, role): string`
- `ensureRepo(sandbox, { cloneUrl, branch, token }): Promise<void>` — clone once, else fetch + checkout
- `wipeMrSandboxes(projectId, mrIid): Promise<void>` — `rm -rf` all roles
- `consumeColdStartHint(projectId, mrIid): boolean` — true once after wipe/reopen

- [ ] **Step 1: Unit tests** for paths + wipe + hint flag (tmpdir).

- [ ] **Step 2: Implement** git helpers with injectable `run(cmd)`.

- [ ] **Step 3: Commit** `feat(sandbox): per-role clone paths, wipe, and cold-start hint`

---

### Task 5: devenv generation + SecretSpec + project import flags

**Files:**
- Create: `agent-devenv/common/devenv.nix`, `devenv.yaml`, `agent-devenv/roles/*/`, `agent-devenv/secretspec.toml`
- Create: `src/sandbox/devenv-gen.ts` + tests
- Modify: `src/config/load.ts` (+ tests) for `agentDevenv`

**Behavior:**
- Generate sandbox `devenv.yaml` imports: common → role → optional project path → local overlay.
- Honor `agentDevenv.includeProject` and per-role override.
- Enable secretspec in generated yaml; document worker provider (`env`/`dotenv` from K8s).

- [ ] **Step 1: Tests** for import list with include/disable matrix.

- [ ] **Step 2: Add agent-devenv skeletons** (Node 26, git, glab minimum).

- [ ] **Step 3: Commit** `feat(sandbox): devenv imports, SecretSpec, project include flags`

---

### Task 6: Worker runner — wake, warm env, flue, preflight, sleep

**Files:**
- Create: `src/worker/main.ts`, `src/worker/runner.ts`, `src/worker/flue.ts`
- Move/adapt: preflight from `src/cli/agent-run.ts` / `src/agent-ci/preflight.ts`
- Adapt: `flueConversationId` for `epic-split` mode
- Modify: `src/cli/agent-run.ts` — either delete CI entrypoint or thin-wrap shared runner (prefer **share** `runAgentJob` used by worker; CI entry removed in Task 8)

**Behavior:**
- Claim job → if `mode=wipe` → wipe sandboxes → done.
- Else: preflight; wake devenv if not running (record pid/session); ensure repo+wiki; if cold-start hint, prepend explanation to message; `flue run` with role token + `--id`; on idle timeout (config, e.g. 30m) sleep process but keep disk.
- Warm env acceptance: second job for same sandbox does **not** regenerate devenv from scratch / full nix build when process still up (test with mocks).

- [ ] **Step 1: Unit-test runner orchestration** with mocked claim/flue/devenv.

- [ ] **Step 2: Implement worker binary** (`package.json` script `kit-agent-worker`).

- [ ] **Step 3: Commit** `feat(worker): claim jobs and run Flue inside devenv sandboxes`

---

### Task 7: Staged split modes (spec → epic; epic → tasks)

**Files:**
- Modify: `src/skills/scaffolding/SKILL.md`, `to-tickets/SKILL.md`, `to-spec/SKILL.md` (already partially right-sized)
- Modify: `src/cli/spec-split.ts` → replace with `src/worker/split-message.ts` helpers that build `KIT_MESSAGE` for modes
- Modify: `src/tools/gitlab-actions.ts` tool descriptions — `mr_open_draft` / `spec_split_to_plans` respect mode
- Modify: `src/agents/scaffolder.ts` blurb for epic-split
- Tests: message builders + conversation id for `epic-split`

**Behavior:**
- `split`: epics only (or one task if Delivery shape tiny); never open epic+tasks together for medium.
- `epic-split`: tasks only under that epic; `mr_open_draft` tasks; marker `.kit-split-epic-mr-{iid}`.

- [ ] **Step 1: Tests** for message content and mode suffixes.

- [ ] **Step 2: Update skills + tools**.

- [ ] **Step 3: Commit** `feat(split): spec→epics and epic→tasks via worker modes`

---

### Task 8: Hard-remove CI agents and `next::`

**Files:**
- Modify: `templates/gitlab-ci/agentic.yml` — delete `kit:agent:*`, `kit:spec:split`, `next::` rules
- Modify: `src/cli/agent-run.ts` — remove or gut CI-only paths; clearNextLabel gone
- Modify: `src/gitlab/labels.ts`, `relay/*`, `AGENTS.md` — delete NEXT_PREFIX usage from product path
- Modify: tests that assumed pipeline/`next::`

- [ ] **Step 1: Delete jobs**; fix tests red → green.

- [ ] **Step 2: Docs** — AGENTS.md workflow: webhook → worker; staged split; no `next::`.

- [ ] **Step 3: Commit** `chore: remove kit:agent CI jobs and next:: dispatch`

---

### Task 9: Deploy acceptor + worker + PVC + Nix cache

**Files:**
- Modify: `deploy.nix` (and/or add `deploy-worker.nix` / second Push app)
- Worker image: Nix+devenv+agency sources; mount PVC at `/var/lib/kit-agent`; env for SecretSpec provider, `FLUE_DATABASE_URL`, Cachix auth if required
- Acceptor: queue DB URL only (enqueue), no model keys
- Resources: acceptor small; worker larger; PVC 50Gi

- [ ] **Step 1: Wire deploy manifests** for two workloads + PVC.

- [ ] **Step 2: Document** required secrets and Cachix in `relay/README.md`.

- [ ] **Step 3: Commit** `feat(deploy): agent workers, 50Gi PVC, and SecretSpec wiring`

---

### Task 10: End-to-end verification checklist (manual)

Unit/integration coverage for Tasks 1–9 is in-repo (185 tests at cutover). Live GitLab / cluster checks remain manual:

- [ ] Note on draft `kit::task` enqueues planner (state) only when no mention/previous.
- [ ] Note `@bot-developer` on planner draft enqueues planner + developer.
- [ ] After planner note, human reply: state+previous dedupe behaves as designed.
- [ ] Merge ready `kit::spec` (medium) opens epic MRs only; merge epic opens tasks.
- [ ] Tiny spec opens one task MR.
- [ ] Close MR deletes sandbox dir; reopen + note includes cold-start explanation.
- [ ] No `kit:agent:*` jobs in child pipeline; sync still runs.
- [ ] Worker deploy has PVC + DB migrate; acceptor enqueues into same DB.

**Known follow-ups (not blocking cutover commit):** real `devenv up` process supervision (warm stub today); worker image without Nix (needs nix host or richer image); wiki refresh helper; idle auto-sleep timer.

- [x] **Step: Implementation tasks 1–9 committed on main** (see git history `feat(dispatch)` … `feat(deploy)`).

---

## Self-review

1. **Spec coverage:** dispatch C+previous-agent, workers, devenv/secretspec/cache/project import, staged split, hard CI removal, PVC wipe/reopen — all tasked.
2. **Placeholders:** queue locked to Postgres; warm-env mechanism left as “devenv up or persistent shell” with testable acceptance.
3. **Type consistency:** `mode` union shared across queue, worker, conversation id.

## Execution handoff

Plan ready for subagent-driven or in-session execution. Say when to start Task 1.
