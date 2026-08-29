# SlopKit Agency Flue Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Deno/OpenCode/Handlebars agency runtime with a Node 26 + Flue `@slopkit/agency` package, `.slopkit/` layout, role-scoped GitLab tools, hybrid sync, and a GitLab CI component for the Scaffolder→Planner→Developer→Reviewer→Tester loop.

**Architecture:** This repo becomes the agency package + CI component. Flue lives inside the package (`flue.config.ts` is internal only). Child projects configure via `.slopkit/config.ts` and `include:` the component. Agents run with `flue run` + `local()` on the CI checkout. GitLab mutations go through role-scoped tools; round budget is computed from MR label history since last `status::blocked`.

**Tech Stack:** Node 26, npm, `@flue/runtime` / `@flue/cli` 2.x, Valibot, Vitest, GitLab REST API, GitLab CI/CD components

**Spec:** `docs/superpowers/specs/2026-08-29-slopkit-flue-agency-design.md`

## Global Constraints

- Node **26** for CI images and `engines.node` (use `node:26` / `>=26`). Local toolchain via **devenv** (`devenv.nix` → `languages.javascript.package = pkgs.nodejs_26`); enter with `devenv shell` or direnv.
- **Model resolution:** hardcoded `DEFAULT_MODEL` (`deepseek/deepseek-v4-flash`) → `FLUE_MODEL` env → `.slopkit/config.ts` `model` → optional **per-agent override**. Globals apply first; agents may still override via factory/options.
- No `flue.config.ts` in child-facing templates; only `.slopkit/config.ts`.
- No clone server; Flue `local()` only.
- Package name: `@slopkit/agency`.
- Agent CI jobs named `kit:agent:<role>`; sync jobs `kit:sync-push` / `kit:sync-webhook`.
- Labels: `kit::spec|epic|task` and `status::*` as in the spec (hyphenated statuses).
- Round budget max **5**, counted from MR history **since last `status::blocked`**; no file counter as source of truth.
- TDD: write failing tests before implementation for library code.
- Do not push or publish packages/images unless the human explicitly asks.
- Keep existing Deno tree runnable until Task 9 removes it (or gate behind clear “legacy” paths); prefer additive Node package in `package/` then cut over.

## File map (target)

```text
package.json                 # @slopkit/agency (Node)
flue.config.ts               # INTERNAL Flue config (agency only)
tsconfig.json
vitest.config.ts
src/
  index.ts                   # public exports
  config/
    schema.ts                # Valibot schema for .slopkit/config.ts shape
    load.ts                  # load + merge defaults + FLUE_MODEL
  gitlab/
    client.ts                # authenticated REST helper
    labels.ts                # status/type label constants
    mr-history.ts            # label events + round budget
  tools/
    types.ts                 # Role, ToolContext
    acl.ts                   # allowlists per role
    create-tools.ts          # Flue useTool factories per role
  sync/
    paths.ts                 # .slopkit path helpers
    frontmatter.ts
    push.ts                  # fs → GitLab
    pull.ts                  # GitLab → fs
  agents/
    scaffolder.ts
    planner.ts
    developer.ts
    reviewer.ts
    tester.ts
  skills/                    # agency default skills (markdown)
templates/
  gitlab-ci/
    agentic.yml              # CI component / include template
  child/
    .slopkit/config.ts       # child config template (no flue.config)
relay/
  server.ts                  # webhook → pipeline trigger
AGENTS.md                    # canonical workflow (SlopKit)
docs/superpowers/specs/...   # already exists
```

**Rulings locked for executors:**

- Round-budget events counted: each time MR resource label events show **add** of `status::ready-for-review`, `status::testing`, or `status::changes-requested`, after the timestamp of the latest **add** of `status::blocked` (if none, from MR start).
- Epic MRs are planning-only; implementation runs on `kit::task` MRs.
- GitLab component path for v1: ship `templates/gitlab-ci/agentic.yml` includable via `include: project: ... file:`; promote to formal component catalog in a later change if needed.
- Agency Flue source root: repo `src/` (Node). Legacy Deno code stays under existing paths until Task 9.

---

### Task 1: Node package scaffold + Flue internal config

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `flue.config.ts`, `src/config/model.ts`, `src/index.ts`, `src/agents/scaffolder.ts` (minimal stub)
- Create: `.nvmrc` or `engines` in package.json with `>=26`
- Modify: `.gitignore` for `node_modules/`, `dist/`
- Test: `src/config/load.test.ts` will land in Task 2; Task 1 smoke is `npm test` empty + `npx flue run`

**Interfaces:**
- Produces: npm package `@slopkit/agency` installable; `flue.config.ts` with `target: 'node'`; stub agent export `Scaffolder`; project-global `getProjectModel` / `DEFAULT_MODEL`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "@slopkit/agency",
  "version": "0.1.0",
  "type": "module",
  "engines": { "node": ">=26" },
  "exports": {
    ".": "./src/index.ts"
  },
  "scripts": {
    "test": "vitest run",
    "check:types": "tsc --noEmit",
    "flue:scaffolder": "flue run src/agents/scaffolder.ts"
  },
  "dependencies": {
    "@flue/runtime": "2.0.3",
    "valibot": "^1.0.0"
  },
  "devDependencies": {
    "@flue/cli": "2.0.3",
    "@types/node": "^24.0.0",
    "typescript": "^5.8.0",
    "vitest": "^3.0.0"
  }
}
```

- [ ] **Step 2: Add `flue.config.ts`, `tsconfig.json`, `vitest.config.ts`, stub agent**

`flue.config.ts` (agency-internal only):

```ts
import { defineConfig } from '@flue/runtime/config';

export default defineConfig({
  target: 'node',
});
```

Create `src/config/model.ts`:

```ts
export const DEFAULT_MODEL = 'deepseek/deepseek-v4-flash';

export type ModelResolveInput = {
  agentModel?: string | null;
  configModel?: string | null;
  env?: NodeJS.ProcessEnv;
};

/** hardcoded default → FLUE_MODEL → config → agent override */
export function getProjectModel(input?: ModelResolveInput | NodeJS.ProcessEnv): string;
```

Minimal `src/agents/scaffolder.ts` uses `getProjectModel({ agentModel: options?.model })`.

`src/index.ts` exports `Scaffolder`, `getProjectModel`, `DEFAULT_MODEL`.

- [ ] **Step 3: `npm install` and typecheck**

Run: `npm install && npm run check:types`  
Expected: success (engines warning OK if local Node is 24; CI will use 26)

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json flue.config.ts tsconfig.json vitest.config.ts src/config/model.ts src/index.ts src/agents/scaffolder.ts .gitignore
git commit -m "feat: scaffold Node @slopkit/agency with Flue"
```

---

### Task 2: `.slopkit/config` schema and loader

**Files:**
- Create: `src/config/schema.ts`, `src/config/load.ts`, `src/config/load.test.ts`
- Create: `templates/child/.slopkit/config.ts`
- Modify: `src/index.ts` to export `loadSlopkitConfig`, `SlopkitConfig`

**Interfaces:**
- Consumes: none beyond Node fs
- Produces:

```ts
export type SlopkitConfig = {
  model: string;
  agents: { scaffolder: boolean; planner: boolean; developer: boolean; reviewer: boolean; tester: boolean };
  previewEnvironments: boolean;
  sync: { onPush: boolean; onWebhook: boolean };
};

export function loadSlopkitConfig(projectRoot: string, env?: NodeJS.ProcessEnv): Promise<SlopkitConfig>;
```

Defaults: model `deepseek/deepseek-v4-flash`; all agents true; `previewEnvironments: false`; sync both true. `env.FLUE_MODEL` overrides config `model`. Extend `getProjectModel` (Task 1) so `loadSlopkitConfig` is the single place that resolves file+env; agents keep calling `getProjectModel()` / `cfg.model` only — never a role-specific model.

- [ ] **Step 1: Write failing tests in `src/config/load.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSlopkitConfig } from './load.ts';

describe('loadSlopkitConfig', () => {
  it('returns defaults when .slopkit/config.ts is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'slopkit-'));
    const cfg = await loadSlopkitConfig(root, {});
    expect(cfg.model).toBe('deepseek/deepseek-v4-flash');
    expect(cfg.agents.scaffolder).toBe(true);
  });

  it('lets FLUE_MODEL override model', async () => {
    const root = await mkdtemp(join(tmpdir(), 'slopkit-'));
    const cfg = await loadSlopkitConfig(root, { FLUE_MODEL: 'anthropic/claude-sonnet-4-6' });
    expect(cfg.model).toBe('anthropic/claude-sonnet-4-6');
  });
});
```

- [ ] **Step 2: Run test — expect FAIL**

Run: `npx vitest run src/config/load.test.ts`  
Expected: FAIL (module missing)

- [ ] **Step 3: Implement schema + loader**

Use Valibot for the exported config object shape. For v1, if `.slopkit/config.ts` exists, dynamically import it and read `default` export (plain object); merge with defaults. If missing, defaults only. Document that child config must `export default { ... }` satisfying the schema. Update `getProjectModel` to accept optional resolved config model so one global value feeds every agent.

- [ ] **Step 4: Run tests — expect PASS**

- [ ] **Step 5: Add `templates/child/.slopkit/config.ts` example and commit**

```bash
git commit -m "feat: add .slopkit/config loader and defaults"
```

---

### Task 3: Labels + MR status state machine + round-budget

**Files:**
- Create: `src/gitlab/labels.ts`, `src/gitlab/status-machine.ts`, `src/gitlab/status-machine.test.ts`, `src/gitlab/mr-history.ts`, `src/gitlab/mr-history.test.ts`, `src/gitlab/client.ts` (minimal)
- Modify: `src/index.ts` exports

**Interfaces:**
- Produces:

```ts
export const STATUS = {
  draft: 'status::draft',
  ready: 'status::ready',
  inProgress: 'status::in-progress',
  readyForReview: 'status::ready-for-review',
  changesRequested: 'status::changes-requested',
  approved: 'status::approved',
  testing: 'status::testing',
  deployApproved: 'status::deploy-approved',
  blocked: 'status::blocked',
} as const;

export type MrStatus = (typeof STATUS)[keyof typeof STATUS];
export type AgentRole = 'scaffolder' | 'planner' | 'developer' | 'reviewer' | 'tester';

export type StatusSideEffect =
  | 'ensure_draft'
  | 'undraft'
  | 'gitlab_request_changes'
  | 'gitlab_approve'
  | 'post_block_summary';

export type StatusTransition = {
  from: MrStatus;
  to: MrStatus;
  roles: readonly AgentRole[];
  sideEffects: readonly StatusSideEffect[];
};

/** Canonical edges — single source of truth for tools + docs + side effects. */
export const STATUS_TRANSITIONS: readonly StatusTransition[];

export function parseMrStatus(labels: string[]): MrStatus | null;
export function canTransition(role: AgentRole, from: MrStatus, to: MrStatus): boolean;
export function transitionsForRole(role: AgentRole): StatusTransition[];
export function transitionsFrom(role: AgentRole, from: MrStatus): StatusTransition[];
export function sideEffectsFor(from: MrStatus, to: MrStatus): readonly StatusSideEffect[];

/**
 * Apply label transition and all sideEffects in one workflow
 * (undraft / GitLab approve / request_changes / notes). Agents call this
 * only via createSetStatusTool — never undraft/approve as separate tools.
 */
export async function setStatus(ctx: ToolContext, to: MrStatus): Promise<void>;
```

Populate `STATUS_TRANSITIONS` exactly as in the design spec table (including side-effect columns and `* → blocked`).

Budget window: `windowStart` = `createdAt` of latest `add` of `status::blocked`, else null (count from beginning).  
`rounds` = number of `add` events for `ready-for-review` | `testing` | `changes-requested` with `createdAt >= windowStart`.  
`shouldBlockForBudget`: true if `rounds >= 5` and `status::deploy-approved` is not in `currentLabels`.

- [ ] **Step 1: Write failing tests for machine** — illegal edges, role denied (tester↛approved), sideEffects on `in-progress→ready-for-review` include `undraft`, reviewer `→approved` includes `gitlab_approve`, blocked escape denied

- [ ] **Step 2: Write failing tests for round budget** — no blocked, after blocked reset, deploy-approved present, exactly 5

- [ ] **Step 3: Run — FAIL**

- [ ] **Step 4: Implement `status-machine.ts` + history helpers + thin `fetchMrLabelEvents`**

- [ ] **Step 5: Tests PASS**

- [ ] **Step 6: Commit** `feat: MR status state machine with transition side effects`

---

### Task 4: Role-scoped tool factory (setStatus + ACL)

**Files:**
- Create: `src/tools/types.ts`, `src/tools/acl.ts`, `src/tools/acl.test.ts`, `src/tools/set-status.ts`, `src/tools/set-status.test.ts`, `src/tools/create-tools.ts`
- `setStatus` applies labels **and** side effects (draft flag, MR approvals) in one call

**Interfaces:**

```ts
export type AgentRole = 'scaffolder' | 'planner' | 'developer' | 'reviewer' | 'tester';

export type ToolName =
  | 'mr.comment'
  | 'mr.setStatus'       // role-scoped factory; includes draft/review side effects
  | 'mr.openDraft'       // create draft MR only (scaffolder opening epic/task MRs) — not undraft
  | 'spec.splitToPlans'
  | 'git.pushBranch';

export function isToolAllowed(role: AgentRole, tool: ToolName): boolean;

/**
 * Build the only status tool this role may see.
 * - description lists transitionsForRole(role) **and** each edge's side effects
 * - args: `to` limited to targets that role may ever reach
 * - run: canTransition → setStatus (labels + side effects atomically)
 */
export function createSetStatusTool(role: AgentRole, ctx: ToolContext): FlueToolDef;

export function createToolsForRole(role: AgentRole, ctx: ToolContext): FlueToolDef[];
```

Allowlist for non-status tools:

| Role | Allowed |
|------|---------|
| scaffolder | `mr.comment`, `mr.setStatus`, `mr.openDraft`, `spec.splitToPlans` |
| planner | `mr.comment`, `mr.setStatus` |
| developer | `mr.comment`, `mr.setStatus`, `git.pushBranch` |
| reviewer | `mr.comment`, `mr.setStatus` |
| tester | `mr.comment`, `mr.setStatus` |

**No** agent tools for `undraft`, `approve`, or `requestChanges` alone — those are side effects of `setStatus`.  
**Denied for all agents:** leaving `blocked`, merge MR, transitions not allowed for their role. Budget check inside `setStatus` before applying round-starting targets.

- [ ] **Step 1: Failing tests** — Tester description must not offer `approved`; Developer `→ready-for-review` run triggers undraft side effect once (mock); Reviewer `→approved` triggers gitlab_approve; no separate undraft tool in `createToolsForRole('developer')`

- [ ] **Step 2: Implement ACL + `createSetStatusTool` + `setStatus` with side-effect hooks (mockable)**

- [ ] **Step 3: Tests PASS**

- [ ] **Step 4: Commit** `feat: role-scoped setStatus factory with draft/review side effects`

---

### Task 5: Sync paths + frontmatter + push/pull stubs

**Files:**
- Create: `src/sync/paths.ts`, `src/sync/frontmatter.ts`, `src/sync/frontmatter.test.ts`, `src/sync/push.ts`, `src/sync/pull.ts`, `src/sync/push.test.ts`
- Create: CLI entry `src/cli/sync-push.ts`, `src/cli/sync-pull.ts` runnable via `node --import tsx` or compiled later

**Interfaces:**

```ts
export function plansRoot(projectRoot: string): string; // join(projectRoot, '.slopkit/plans')
export function specsRoot(projectRoot: string): string;

export type KitFrontmatter = {
  gitlab_iid?: number;
  mr_iid?: number;
  web_url?: string;
  synced_at?: string;
  status?: string;
  title?: string;
};

export function parseFrontmatter(md: string): { frontmatter: KitFrontmatter; body: string };
export function serializeFrontmatter(fm: KitFrontmatter, body: string): string;
```

Push/pull v1: walk `.slopkit/specs` and `.slopkit/plans/**`; for files with `gitlab_iid`/`mr_iid`, update description via API; for notes.md, replace with serialized note thread. Pull: fetch issue/MR + notes, write files. Conflict: if `git status` dirty for target path and incoming differs, skip write and collect path for sync-MR (implement sync-MR creation in Task 7 if time; otherwise return `conflicts: string[]`).

- [ ] **Step 1: Frontmatter + path unit tests**

- [ ] **Step 2: Implement**

- [ ] **Step 3: Commit** `feat: .slopkit sync frontmatter and push/pull core`

---

### Task 6: Wire five Flue agents + skills + AGENTS.md

**Files:**
- Replace stubs: `src/agents/{scaffolder,planner,developer,reviewer,tester}.ts`
- Create: `src/skills/*/SKILL.md` (scaffolding, planning, implementing, reviewing, testing)
- Rewrite: root `AGENTS.md` — keep CI Status Checks + Learned sections; add canonical SlopKit workflow from the spec (hybrid sync, roles, budget, `.slopkit/` layout, no raw GitLab mutation CLI)

Each agent: `useModel` from `loadSlopkitConfig`; `useSandbox(local({ env... }))`; `useTool` from `createToolsForRole`; return instructions pointing at skills + budget limit (5 rounds, history since blocked).

- [ ] **Step 1: Port workflow text into `AGENTS.md` (STE/unslop: concrete, no fluff)**

- [ ] **Step 2: Implement agents + skills**

- [ ] **Step 3: Smoke `npx flue run src/agents/scaffolder.ts --message "ping"` when `DEEPSEEK_API_KEY` present; otherwise skip with documented note in commit body**

- [ ] **Step 4: Commit** `feat: add SlopKit Flue agents, skills, and AGENTS workflow`

---

### Task 7: GitLab CI template (`kit:*` jobs)

**Files:**
- Create: `templates/gitlab-ci/agentic.yml`
- Create: `templates/child/.gitlab-ci.yml` (thin include example)
- Modify: root `.gitlab-ci.yml` to add a Node 26 job that runs `npm test` / `npm run check:types` (keep Deno jobs until Task 9)

`templates/gitlab-ci/agentic.yml` outline:

```yaml
spec:
  inputs:
    agency_version:
      default: '0.1.0'
    node_image:
      default: 'node:26'

---
.kit_node:
  image: $[[ inputs.node_image ]]
  before_script:
    - npm ci
    - node -v

kit:sync-push:
  extends: .kit_node
  stage: sync
  script:
    - npx tsx node_modules/@slopkit/agency/src/cli/sync-push.ts
  rules:
    - if: $CI_PIPELINE_SOURCE == "push" || $CI_PIPELINE_SOURCE == "merge_request_event"

kit:sync-webhook:
  extends: .kit_node
  stage: sync
  script:
    - npx tsx node_modules/@slopkit/agency/src/cli/sync-pull.ts
  rules:
    - if: $CI_PIPELINE_SOURCE == "trigger" && $KIT_EVENT

kit:agent:scaffolder:
  extends: .kit_node
  script:
    - npx flue run node_modules/@slopkit/agency/src/agents/scaffolder.ts --message "$KIT_MESSAGE"
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event" && $CI_MERGE_REQUEST_LABELS =~ /kit::spec/

# planner / developer / reviewer / tester analogously with status/label rules
```

Adjust install path for when the child depends on `@slopkit/agency` or when running inside this monorepo (`npm ci` at agency root).

- [ ] **Step 1: Author YAML + child example**

- [ ] **Step 2: Add `test-node` job to agency `.gitlab-ci.yml` with `image: node:26`**

- [ ] **Step 3: Commit** `feat: add kit CI template and Node 26 test job`

---

### Task 8: Webhook relay

**Files:**
- Create: `relay/server.ts`, `relay/README.md`
- Create: `relay/server.test.ts` (pure mapping from GitLab webhook payload → trigger variables)

**Interfaces:**

```ts
export function mapWebhookToTriggerVars(event: unknown): Record<string, string> | null;
// returns null if event should be ignored
// sets KIT_EVENT, KIT_IID, KIT_MR_IID, KIT_ACTION, KIT_MESSAGE as applicable
```

- [ ] **Step 1: Tests for issue open, MR note, ignore other**

- [ ] **Step 2: Implement HTTP server POST `/hooks/gitlab` → `POST /projects/:id/trigger/pipeline`**

- [ ] **Step 3: Commit** `feat: add GitLab webhook relay for kit sync/agent triggers`

---

### Task 9: Retire Deno agent runtime (clone server, OpenCode, Handlebars agents)

**Files:**
- Delete or move to `legacy/`: `scripts/repo-clone-server.ts`, `src/clone-client.ts`, `src/agent/opencode.ts`, Handlebars-driven `agents/*.md` used only by Deno scripts, Deno `scripts/{brainstorm,epic-*,task-*}.ts` entrypoints superseded by Flue agents
- Update: root `README.md`, `Dockerfile*`, agency `.gitlab-ci.yml` (drop Deno agent image path or mark legacy)
- Keep: `scripts/wait-ci.sh`, GitLab host notes in AGENTS.md

- [ ] **Step 1: Inventory imports; remove dead code in one commit after Node path green**

- [ ] **Step 2: `npm test` + Deno tests removed or skipped**

- [ ] **Step 3: Commit** `chore: remove Deno OpenCode clone-server agency runtime`

---

### Task 10: Integration smoke + packaging docs

**Files:**
- Create: `tests/integration/round-budget.fixture.json` + test already covered
- Update: `README.md` — how children `include` template, set secrets, `.slopkit/config.ts`
- Update: `project-template/` → thin `.slopkit/` + include example (replace old Deno template)

- [ ] **Step 1: README + child template**

- [ ] **Step 2: Commit** `docs: document SlopKit agency CI include and .slopkit layout`

---

## Spec coverage checklist

| Spec area | Task |
|-----------|------|
| Node 26 + Flue, no clone server | 1, 9 |
| `.slopkit/config` wraps Flue | 2 |
| `.slopkit/` plans/specs layout | 5, 6 |
| Agents Scaffolder→Tester | 6 |
| Labels + statuses | 3, 4 |
| Round budget from MR history since blocked | 3 |
| Role-scoped tools | 4, 6 |
| Sync CI + webhook | 5, 7, 8 |
| `kit:agent:*` jobs | 7 |
| AGENTS.md workflow | 6 |
| Remove OpenCode/Handlebars/Deno runtime | 9 |

## Execution note

Prefer **subagent-driven-development**: one fresh implementer per task, review between tasks, no pause for human check-in unless blocked by push/publish/security.
