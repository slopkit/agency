# Guardian Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `kit-guardian` agent ("House") that runs daily per enrolled project, turns the most impactful protector "expected" violations into a draft `kit::spec` MR (marker `kit::protector`), merges it, then acts as the final merge gate for its fixes — verifying the violation is actually resolved before merging or requesting changes.

**Architecture:** The guardian is a **7th `AgentRole`** (not a steward-style `KitRole`), because it merges and requests-changes through the status machine. It reads `.protector/expect.nix`, ranks entries, and opens specs via `mr_open_draft`. A new `layers/protector` ships the `protector` binary + usage skill for the fallback verification path. A schedule-only `kit:guardian-review` job in `agentic.yml` dispatches a per-project session (`agency-guardian-<projectId>-<date>`), and `kit:ensure-guardian-schedule` creates the cron. No Rig change is required.

**Tech Stack:** TypeScript (Node 26, `--experimental-strip-types`), Flue runtime, valibot, GitLab REST/glab, Nix flakes (Rig layers), Vitest.

**Spec:** `docs/superpowers/specs/2026-10-04-guardian-agent-design.md`

## Global Constraints

- Node 26, ES modules, TypeScript strip-only: **no constructor parameter properties**; ESLint `@typescript-eslint/parameter-properties` enforces it (`npm run lint`).
- Guardian **is** an `AgentRole` (7th): it appears in `ALL_AGENT_ROLES`, `RUNTIME_AGENT_ROLES`, the status machine block edges, and `scripts/ci-publish-agents.sh` with no special-casing.
- Guardian tools: `mr.comment`, `mr.setStatus`, `mr.openDraft`, `mr.merge`, `memory.*`. Never `git.pushBranch`, `spec.splitToPlans`, `web.search`, `session.transcripts`.
- Marker label `kit::protector` (new `KIT.protector`), carried from the guardian's spec through its split tasks.
- Session name `agency-guardian-<projectId>-<date>`; conversation id `kit-cron-guardian-<projectId>-<date>`.
- Spec output: `.slopkit/specs/<slug>/SPEC.md`, labels `[kit::spec, kit::protector, status::draft]`, draft MR, then guardian merges it (pipeline green).
- Fixes are refactor-only, no UX change; acceptance = delete the expect entry, never silence.
- Secrets are never written to files or MRs; only declared by name.
- Agency checks: `npm run check:types`, `npm run lint`, `npm test`.

---

## Phase 1 — Role model, identity, state machine, dispatch

### Task 1: Add `guardian` to `AgentRole` and the `KIT.protector` label

**Files:**
- Modify: `src/gitlab/labels.ts`
- Test: `src/gitlab/labels.test.ts` (create if absent)

**Interfaces:**
- Produces: `AgentRole` includes `"guardian"`; `ALL_AGENT_ROLES` includes `"guardian"`; `KIT.protector = "kit::protector"`.

- [ ] **Step 1: Write the failing test** `src/gitlab/labels.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { ALL_AGENT_ROLES, KIT } from "./labels.ts";

describe("guardian role model", () => {
  it("is an agent role", () => {
    expect(ALL_AGENT_ROLES).toContain("guardian");
  });
  it("defines the protector marker label", () => {
    expect(KIT.protector).toBe("kit::protector");
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm test -- src/gitlab/labels.test.ts`
Expected: FAIL — `guardian` missing / `KIT.protector` undefined.

- [ ] **Step 3: Implement** `src/gitlab/labels.ts`

```ts
export const KIT = {
  spec: "kit::spec",
  epic: "kit::epic",
  task: "kit::task",
  docs: "kit::docs",
  preview: "kit::preview",
  protector: "kit::protector",
} as const;

export type AgentRole =
  | "scaffolder"
  | "planner"
  | "developer"
  | "reviewer"
  | "tester"
  | "documenter"
  | "guardian";

export const ALL_AGENT_ROLES: readonly AgentRole[] = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
  "documenter",
  "guardian",
] as const;
```

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/gitlab/labels.test.ts && npm run check:types`
Expected: PASS (typecheck may surface downstream `Record<AgentRole, …>` exhaustiveness errors in `src/tools/acl.ts` — those are fixed in Task 3; land this commit alone and expect `npm run check:types` to fail here is acceptable only if you then fix it in Task 3 immediately).

- [ ] **Step 5: Commit**

```bash
git add src/gitlab/labels.ts src/gitlab/labels.test.ts
git commit -m "feat(labels): add guardian agent role and kit::protector marker"
```

### Task 2: Guardian identity, avatar, status edge, and dispatch routing

**Files:**
- Modify: `src/agents/identities.ts` (`AGENT_IDENTITIES`, `RUNTIME_AGENT_ROLES`, `roleFromLabels`)
- Modify: `src/gitlab/status-machine.ts` (`STATUS_TRANSITIONS`)
- Modify: `agents/avatars.nix`
- Generate: `src/identities/avatars/house.png`
- Test: `src/roles.test.ts`, `src/agents/identities.test.ts`, `src/gitlab/status-machine.test.ts`

**Interfaces:**
- Produces: guardian `AgentIdentity` (`kit-guardian`, `House (guardian)`, `house.png`, `KIT_TOKEN_GUARDIAN`); `RUNTIME_AGENT_ROLES` includes `"guardian"`; `roleFromLabels` returns `"guardian"` for `deploy-approved`+`kit::protector` and `null` for `kit::spec`+`kit::protector`; `canTransition("guardian", "deploy-approved", "changes-requested")` is true and false for every other `AgentRole`.

- [ ] **Step 1: Write the failing tests**

In `src/roles.test.ts` (extend):

```ts
it("guardian is an MR AgentRole (unlike steward)", () => {
  expect(ALL_AGENT_ROLES).toContain("guardian");
  expect(isAgentRole("guardian")).toBe(true);
  expect(AGENT_IDENTITIES.find((i) => i.role === "guardian")?.username).toBe("kit-guardian");
});
```

In `src/agents/identities.test.ts` (add):

```ts
import { roleFromLabels } from "./identities.ts";
import { KIT, STATUS } from "../gitlab/labels.ts";

describe("roleFromLabels with guardian", () => {
  it("routes deploy-approved protector MRs to guardian", () => {
    expect(roleFromLabels([STATUS.deployApproved, KIT.protector])).toBe("guardian");
  });
  it("keeps non-protector deploy-approved on developer", () => {
    expect(roleFromLabels([STATUS.deployApproved])).toBe("developer");
  });
  it("does not dispatch scaffolder refine for guardian specs", () => {
    expect(roleFromLabels([KIT.spec, KIT.protector, STATUS.draft])).toBeNull();
  });
});
```

In `src/gitlab/status-machine.test.ts` (add):

```ts
import { canTransition } from "./status-machine.ts";
import { STATUS } from "./labels.ts";

it("only guardian requests-changes from deploy-approved", () => {
  expect(canTransition("guardian", STATUS.deployApproved, STATUS.changesRequested)).toBe(true);
  expect(canTransition("developer", STATUS.deployApproved, STATUS.changesRequested)).toBe(false);
  expect(canTransition("tester", STATUS.deployApproved, STATUS.changesRequested)).toBe(false);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm test -- src/roles.test.ts src/agents/identities.test.ts src/gitlab/status-machine.test.ts`
Expected: FAIL.

- [ ] **Step 3: Add the identity** in `src/agents/identities.ts`

Add the `guardian` entry after `documenter`, before `steward`:

```ts
  // Gregory House — greying scruff, stubble, collared shirt, world-weary smirk
  identity("guardian", "House", "house.png", {
    facialHair: "beard",
    facialHairProbability: 100,
    facialHairColor: "8b7d6b",
    glassesProbability: 0,
    earringsProbability: 0,
    hair: "shortFlat",
    hairProbability: 100,
    hairColor: "6b7280",
    eyebrows: "down",
    eyes: "eyes",
    mouth: "smirk",
    nose: "curve",
    shirt: "collared",
    shirtColor: "374151",
    baseColor: "f9c9b6",
    backgroundColor: "e8e8e8",
  }),
```

Add `"guardian"` to `RUNTIME_AGENT_ROLES`:

```ts
export const RUNTIME_AGENT_ROLES: readonly AgentRole[] = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
  "documenter",
  "guardian",
] as const;
```

- [ ] **Step 4: Route dispatch** in `src/agents/identities.ts` `roleFromLabels`

Replace the `deployApproved` line and add the spec guard:

```ts
  if (set.has(STATUS.deployApproved)) {
    return set.has(KIT.protector) ? "guardian" : "developer";
  }
  ...
  if (set.has(KIT.spec) && set.has(KIT.protector)) return null;
  if (set.has(KIT.spec) && set.has(STATUS.draft)) return "scaffolder";
```

(The `kit::spec` + `kit::protector` guard sits immediately before the final `kit::spec` + `draft` scaffolder rule.)

- [ ] **Step 5: Add the guardian status edge** in `src/gitlab/status-machine.ts`

After the `testing → deployApproved` block, add:

```ts
  {
    from: STATUS.deployApproved,
    to: STATUS.changesRequested,
    roles: ["guardian"],
    sideEffects: ["gitlab_request_changes"],
  },
```

- [ ] **Step 6: Add the avatar URL** to `agents/avatars.nix`

```nix
  guardian = "https://agency.slopkit.dev/avatars/house.png";
```

- [ ] **Step 7: Generate the avatar**

Run: `node scripts/fetch-agent-avatars.ts`
Expected: writes `src/identities/avatars/house.png`.

- [ ] **Step 8: Run tests**

Run: `npm test -- src/roles.test.ts src/agents/identities.test.ts src/gitlab/status-machine.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/agents/identities.ts src/gitlab/status-machine.ts agents/avatars.nix src/identities/avatars/house.png src/roles.test.ts src/agents/identities.test.ts src/gitlab/status-machine.test.ts
git commit -m "feat(agents): add guardian identity, status edge, and dispatch routing"
```

### Task 3: Guardian ACL and merge/description changes

**Files:**
- Modify: `src/tools/acl.ts`
- Modify: `src/tools/gitlab-actions.ts` (`createMergeTool`, `createOpenDraftTool`)
- Test: `src/tools/acl.test.ts`, `src/tools/gitlab-actions.test.ts`

**Interfaces:**
- Produces: `ALLOWED.guardian = ["mr.comment", "mr.setStatus", "mr.openDraft", "mr.merge", ...MEMORY_TOOLS]`; `mr_merge` gains a guardian spec branch (`role === "guardian" && labels includes kit::spec` merges on green pipeline without `deploy-approved`); `mr_open_draft` labels include `kit::protector` for guardian specs and its spec description names the role.

- [ ] **Step 1: Write the failing tests**

In `src/tools/acl.test.ts`:

```ts
describe("guardian acl", () => {
  it("grants merge/status/open/comment", () => {
    expect(isToolAllowed("guardian", "mr.merge")).toBe(true);
    expect(isToolAllowed("guardian", "mr.setStatus")).toBe(true);
    expect(isToolAllowed("guardian", "mr.openDraft")).toBe(true);
    expect(isToolAllowed("guardian", "mr.comment")).toBe(true);
    expect(isToolAllowed("guardian", "memory.write")).toBe(true);
  });
  it("denies implementation tools", () => {
    expect(isToolAllowed("guardian", "git.pushBranch")).toBe(false);
    expect(isToolAllowed("guardian", "spec.splitToPlans")).toBe(false);
    expect(isToolAllowed("guardian", "web.search")).toBe(false);
    expect(isToolAllowed("guardian", "session.transcripts")).toBe(false);
  });
});
```

In `src/tools/gitlab-actions.test.ts` (mirror the existing `mr_open_draft` spec block, set `role: "guardian"`):

```ts
it("adds kit::protector to guardian specs", async () => {
  // …write .slopkit/specs/guardian-demo/SPEC.md, then:
  const gitlab = mockGitlab();
  const tool = createOpenDraftTool(makeCtx({ role: "guardian", mrIid: 0, gitlab }));
  const result = await tool.run({ data: { kind: "spec", slug: "guardian-demo", title: "Spec", planPath: rel }, ...runOpts }) as { output: { labels: string[] } };
  expect(result.output.labels).toEqual([KIT.spec, KIT.protector, STATUS.draft]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm test -- src/tools/acl.test.ts src/tools/gitlab-actions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `src/tools/acl.ts`

```ts
  guardian: [
    "mr.comment",
    "mr.setStatus",
    "mr.openDraft",
    "mr.merge",
    ...MEMORY_TOOLS,
  ],
```

- [ ] **Step 4: Implement** `src/tools/gitlab-actions.ts` `createMergeTool`

Add the spec branch after the `docsMerge` line:

```ts
      const specMerge = ctx.role === "guardian" && labels.includes(KIT.spec);
      if (!docsMerge && !specMerge && status !== STATUS.deployApproved) {
        return mergeToolOutput({
          merged: false,
          reason: "not_deploy_approved",
          status: status ?? "",
        });
      }
```

Update the tool `description` to add: "Guardian may also merge its own `kit::spec` once the pipeline is green."

- [ ] **Step 5: Implement** `src/tools/gitlab-actions.ts` `createOpenDraftTool`

Change the spec label branch and default description:

```ts
      const labels = data.kind === "docs"
        ? [KIT.docs, STATUS.readyForReview, ...(data.preview ? [KIT.preview] : [])]
        : data.kind === "spec"
        ? [KIT.spec, ...(ctx.role === "guardian" ? [KIT.protector] : []), STATUS.draft]
        : [data.kind === "epic" ? KIT.epic : KIT.task, STATUS.draft];
      const defaultDescription = data.kind === "docs"
        ? `Documentation follow-up.\n\nOpened by SlopKit documenter.`
        : data.kind === "spec"
        ? `Spec: \`${data.planPath}\`\n\nOpened by SlopKit ${ctx.role}.`
        : `Plan: \`${data.planPath}\`\n\nOpened by SlopKit scaffolder.`;
```

- [ ] **Step 6: Run tests and typecheck**

Run: `npm test -- src/tools && npm run check:types`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/tools/acl.ts src/tools/gitlab-actions.ts src/tools/acl.test.ts src/tools/gitlab-actions.test.ts
git commit -m "feat(tools): guardian acl, spec merge branch, and kit::protector spec labels"
```

---

## Phase 2 — Agent module, skill, and daily dispatcher

### Task 4: Guardian agent module and initial-data schema

**Files:**
- Modify: `src/agents/shared.ts` (`guardianInitialDataSchema`)
- Create: `src/agents/guardian.ts`
- Modify: `src/index.ts`
- Modify: `package.json` (exports + script)
- Test: `src/agents/shared.test.ts`

**Interfaces:**
- Produces: `guardianInitialDataSchema` (`{ projectId, projectPath?, role, mrIid?, commitSha?, date?, mode? }`, `mode` picklist `["daily", "merge"]`); `Guardian` from `src/agents/guardian.ts` with `.initialData`, `.agentName = "guardian"`, `.identity`.

- [ ] **Step 1: Write the failing test** `src/agents/shared.test.ts`

```ts
import { guardianInitialDataSchema } from "./shared.ts";

describe("guardianInitialDataSchema", () => {
  it("accepts a daily event", () => {
    const p = guardianInitialDataSchema.parse({ projectId: "12", role: "guardian", date: "2026-10-04", mode: "daily" });
    expect(p.mode).toBe("daily");
  });
  it("accepts a merge event with mr context", () => {
    const p = guardianInitialDataSchema.parse({ projectId: "12", role: "guardian", mrIid: 9 });
    expect(p.mrIid).toBe(9);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm test -- src/agents/shared.test.ts`
Expected: FAIL — `guardianInitialDataSchema` not exported.

- [ ] **Step 3: Implement** `src/agents/shared.ts`

```ts
export const guardianInitialDataSchema = v.object({
  projectId: v.string(),
  projectPath: v.optional(v.string()),
  role: v.string(),
  mrIid: v.optional(v.number()),
  commitSha: v.optional(v.string()),
  date: v.optional(v.string()),
  mode: v.optional(v.picklist(["daily", "merge"])),
});
export type GuardianInitialData = v.InferOutput<
  typeof guardianInitialDataSchema
>;
```

- [ ] **Step 4: Create** `src/agents/guardian.ts`

```ts
"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  guardianInitialDataSchema,
  mountAgentRuntime,
  type GuardianInitialData,
} from "@slopkit/agency/runtime";
import guardianSkill from "../skills/guardian/SKILL.md";

export function Guardian(options?: { model?: string }) {
  const base = mountAgentRuntime("guardian", options);
  const input = (base.initial ?? {}) as GuardianInitialData;
  useSkill(guardianSkill);
  const mode = input?.mode ?? (base.mrIid > 0 ? "merge" : "daily");
  const blurb = mode === "daily"
    ? "You are House (guardian). Read this project's `.protector/expect.nix`, rank its suppressed violations by guessed consequence (security-relevant first), and open ONE draft `kit::spec` MR covering the most impactful 1-5, then merge it. Fixes are refactors/code improvements only — never change user-visible behavior. Never silence a violation: the fix must delete the expect entry."
    : "You are House (guardian). This `kit::protector` MR is at `status::deploy-approved`. Verify the fix actually resolves its violation — read the `protector check` CI result first, run `protector` yourself only if needed — and merge with `mr_merge` only if the expect entry is removed and no new unexpected violations appear. Otherwise request changes.";
  return agentInstructions(blurb, base);
}
Guardian.initialData = guardianInitialDataSchema;
Guardian.agentName = "guardian";
Guardian.identity = identityForRole("guardian")!;
```

- [ ] **Step 5: Export and register**

In `src/index.ts` add `export { Guardian } from "./agents/guardian.ts";`. In `package.json` `exports` add `"./agents/guardian": "./src/agents/guardian.ts"` and a script `"guardian:daily": "node --experimental-strip-types src/cli/guardian-daily.ts"`.

- [ ] **Step 6: Run tests and typecheck**

Run: `npm test -- src/agents && npm run check:types`
Expected: PASS (Task 5 provides `guardianSkill`; land Task 4 and 5 in the same commit if the import fails to resolve).

- [ ] **Step 7: Commit**

```bash
git add src/agents/shared.ts src/agents/shared.test.ts src/agents/guardian.ts src/index.ts package.json
git commit -m "feat(agents): add guardian agent module and initial-data schema"
```

### Task 5: Guardian methodology skill

**Files:**
- Create: `src/skills/guardian/SKILL.md`
- Test: none (covered by Task 4 import and Task 8 flake check)

- [ ] **Step 1: Write** `src/skills/guardian/SKILL.md`

```markdown
---
name: guardian
description: "Run the daily guardian review: rank this project's protector expected violations and open/merge a kit::spec to fix the most impactful. Use when acting as the guardian."
---

# Guardian review

You are House (guardian). Once a day you reduce this project's protector
"expected" backlog — suppressed code-quality findings in `.protector/expect.nix`
(or `protector.expect.nix`).

## Start
1. Read `.protector/expect.nix` (fall back to `protector.expect.nix`). If absent, stop — no MR.
2. Skip any violation already covered by an open `kit::protector` MR.

## Rank (everybody lies — guess the real consequence)
Sample the list. For each violation classify:
- **minor**: typos, formatting, naming.
- **medium**: missing types, dead code, overly permissive lint gaps.
- **high**: race conditions, memory issues, unsafe/unchecked operations.
Security-relevant findings (eval/injection/unsafe patterns, or a policy whose
failure implies a vulnerability) go first regardless of the other labels.
Order: security+high → high → security+medium → medium → minor. Apply best
practices. New security scanners will add policies later; prefer the policy
name over a hardcoded allowlist.

## Write the spec
Pick 1–5 items, fewer when the backlog is small. Write
`.slopkit/specs/guardian-<slug>/SPEC.md` with, per item: the expect entry
(policy, subject, line), guessed consequence and why, the proposed refactor
(exact files), and the acceptance test — the violation is resolved, its
`.protector/expect.nix` entry is **deleted**, and user-visible behavior is
unchanged. Refactors and code improvements only. Then call `mr_open_draft` with
`kind: "spec"`, `slug`, `title`, and `planPath`. In the MR description, ask
testers to check for regressions. Then merge it with `mr_merge` (pipeline
green). Never silence a violation to make a gate pass.

## Verify before merging a fix
At `status::deploy-approved` on a `kit::protector` MR:
1. Read the MR's `protector check` CI job result first.
2. Only if it is missing or failed, run `protector` yourself (see the
   `protector` skill): `protector check --dir . --gate ci`.
3. Merge only if the expect entry is removed and no new unexpected violations
   remain, and reviews+tests are green. Otherwise `mr_set_status` to
   `changes-requested` with a note explaining why.

## Finish
Comment on the spec MR (or the fix MR) with what you did. Write a one-line
`daily/<date>.md` via `memory_write` (role scope `guardian`).
```

- [ ] **Step 2: Commit**

```bash
git add src/skills/guardian/SKILL.md
git commit -m "feat(skills): add guardian review methodology"
```

### Task 6: Guardian session/conversation names and the daily dispatcher

**Files:**
- Modify: `src/runtime/session.ts`
- Modify: `src/agent-ci/conversation-id.ts`
- Create: `src/cli/guardian-daily.ts`
- Test: `src/runtime/session.test.ts`, `src/agent-ci/conversation-id.test.ts`, `src/cli/guardian-daily.test.ts`

**Interfaces:**
- Produces: `agencyGuardianSessionName(projectId, date)`, `agencyGuardianSessionPrefix(projectId)`, `guardianConversationId(projectId, date)`, `dispatchGuardianDaily(opts): Promise<{ action: "create" | "prompt"; id: string; pruned: number }>`.

- [ ] **Step 1: Write the failing tests**

In `src/runtime/session.test.ts`:

```ts
import { agencyGuardianSessionName, agencyGuardianSessionPrefix } from "./session.ts";
it("names the guardian day session per project", () => {
  expect(agencyGuardianSessionName("42", "2026-10-04")).toBe("agency-guardian-42-2026-10-04");
  expect(agencyGuardianSessionPrefix("42")).toBe("agency-guardian-42-");
});
```

In `src/agent-ci/conversation-id.test.ts`:

```ts
import { guardianConversationId } from "./conversation-id.ts";
it("builds a guardian cron conversation id", () => {
  expect(guardianConversationId("42", "2026-10-04")).toBe("kit-cron-guardian-42-2026-10-04");
  expect(() => guardianConversationId("42", "nope")).toThrow();
});
```

In `src/cli/guardian-daily.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { dispatchGuardianDaily } from "./guardian-daily.ts";

function fakeClient(existing: unknown, sessions: unknown[] = []) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      getByName: async () => existing,
      list: async () => sessions,
      create: async (i: { name?: string }) => { calls.push(`create:${i.name}`); return { id: "new", name: i.name, agent: i.agent, status: "running" }; },
      prompt: async (s: { id: string }) => { calls.push(`prompt:${s.id}`); },
      delete: async (id: string) => { calls.push(`delete:${id}`); },
    },
  };
}

const base = {
  date: "2026-10-04", repoUrl: "https://gitlab.techtailors.net/slopkit/protector-demo.git",
  defaultBranch: "main", projectId: "42", projectPath: "slopkit/protector-demo",
};

describe("dispatchGuardianDaily", () => {
  it("creates a per-project day session and prunes old ones", async () => {
    const { client, calls } = fakeClient(null, [{ id: "old", name: "agency-guardian-42-2026-09-01", agent: "a", status: "stopped" }]);
    const out = await dispatchGuardianDaily({ ...base, client: client as never });
    expect(out.action).toBe("create");
    expect(calls).toContain("create:agency-guardian-42-2026-10-04");
    expect(out.pruned).toBe(1);
  });
  it("prompts an existing day session", async () => {
    const { client, calls } = fakeClient({ id: "day", name: "agency-guardian-42-2026-10-04", agent: "a", status: "running" });
    const out = await dispatchGuardianDaily({ ...base, client: client as never });
    expect(out.action).toBe("prompt");
    expect(calls).toContain("prompt:day");
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm test -- src/runtime/session.test.ts src/agent-ci/conversation-id.test.ts src/cli/guardian-daily.test.ts`
Expected: FAIL — functions not exported / module missing.

- [ ] **Step 3: Implement** `src/runtime/session.ts`

```ts
export function agencyGuardianSessionName(projectId: string, date: string): string {
  return `agency-guardian-${projectId}-${date}`;
}

export function agencyGuardianSessionPrefix(projectId: string): string {
  return `agency-guardian-${projectId}-`;
}
```

- [ ] **Step 4: Implement** `src/agent-ci/conversation-id.ts`

```ts
export function guardianConversationId(projectId: string, date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`guardianConversationId: date must be YYYY-MM-DD (got ${date})`);
  }
  return `kit-cron-guardian-${projectId}-${date}`;
}
```

- [ ] **Step 5: Create** `src/cli/guardian-daily.ts`

```ts
#!/usr/bin/env node
import { RuntimeClient } from "@slopkit/runtime-client";
import { guardianConversationId } from "../agent-ci/conversation-id.ts";
import { agencyGuardianSessionName, agencyGuardianSessionPrefix } from "../runtime/session.ts";

const AGENT = "repo.slopkit.dev/agency-guardian:latest";

export type GuardianRuntimeClient = {
  getByName: (name: string) => Promise<{ id: string; name?: string; agent: string; status: string } | null>;
  list: () => Promise<Array<{ id: string; name?: string; agent: string; status: string }>>;
  create: (input: {
    name?: string;
    agent: string;
    backend?: "nix";
    work?: { prompt?: string; event?: unknown };
    workdir?: { kind: "clone"; url: string; ref?: string };
    env?: Record<string, string>;
  }) => Promise<{ id: string; name?: string; agent: string; status: string }>;
  prompt: (session: { id: string }, prompt: string) => Promise<unknown>;
  delete: (id: string) => Promise<void>;
};

export function buildDailyPrompt(projectPath: string, date: string): string {
  return [
    `Daily guardian review for ${projectPath} on ${date}.`,
    "Read .protector/expect.nix, rank its suppressed violations, open ONE draft kit::spec MR for the most impactful 1-5 (refactor-only), then merge it.",
  ].join(" ");
}

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export async function dispatchGuardianDaily(opts: {
  client: GuardianRuntimeClient;
  date: string;
  repoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
}): Promise<{ action: "create" | "prompt"; id: string; pruned: number }> {
  const name = agencyGuardianSessionName(opts.projectId, opts.date);
  const existing = await opts.client.getByName(name);

  const all = await opts.client.list();
  const prefix = agencyGuardianSessionPrefix(opts.projectId);
  const old = all.filter((s) =>
    (s.name ?? "").startsWith(prefix) &&
    (s.name ?? "") < name &&
    daysBetween(opts.date, (s.name ?? "").replace(prefix, "")) > 7
  );
  for (const s of old) await opts.client.delete(s.id);

  const prompt = buildDailyPrompt(opts.projectPath, opts.date);
  if (existing && (existing.status === "running" || existing.status === "idle" || existing.status === "creating")) {
    await opts.client.prompt(existing, prompt);
    return { action: "prompt", id: existing.id, pruned: old.length };
  }
  if (existing) await opts.client.delete(existing.id);
  const created = await opts.client.create({
    name,
    agent: AGENT,
    backend: "nix",
    work: {
      prompt,
      event: {
        conversationId: guardianConversationId(opts.projectId, opts.date),
        projectId: opts.projectId,
        projectPath: opts.projectPath,
        role: "guardian",
        date: opts.date,
        mode: "daily",
      },
    },
    workdir: { kind: "clone", url: opts.repoUrl, ref: opts.defaultBranch },
  });
  return { action: "create", id: created.id, pruned: old.length };
}

async function main(): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  const client = RuntimeClient.fromEnv(process.env);
  const projectUrl = process.env.CI_PROJECT_URL || "";
  const result = await dispatchGuardianDaily({
    client: client as unknown as GuardianRuntimeClient,
    date,
    repoUrl: process.env.KIT_GUARDIAN_REPO_URL || (projectUrl ? `${projectUrl}.git` : ""),
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "",
  });
  console.log(`guardian-daily ${result.action} id=${result.id} pruned=${result.pruned}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
```

- [ ] **Step 6: Run tests and typecheck**

Run: `npm test -- src/runtime/session.test.ts src/agent-ci/conversation-id.test.ts src/cli/guardian-daily.test.ts && npm run check:types`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/runtime/session.ts src/agent-ci/conversation-id.ts src/cli/guardian-daily.ts src/runtime/session.test.ts src/agent-ci/conversation-id.test.ts src/cli/guardian-daily.test.ts
git commit -m "feat(cli): add guardian session naming and per-project daily dispatcher"
```

---

## Phase 3 — Template job and schedule provisioning

### Task 7: `kit:guardian-review` job and `ensure-guardian-schedule`

**Files:**
- Modify: `templates/gitlab-ci/agentic.yml`
- Create: `scripts/ensure-guardian-schedule.ts`
- Test: `src/ci/guardian-job.test.ts`, `scripts/ensure-guardian-schedule.test.ts`

**Interfaces:**
- Produces: a `kit:guardian-review` job gated on `$CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_GUARDIAN == "1"` running `guardian-daily.ts`; a `kit:ensure-guardian-schedule` manual job running the script; `ensureGuardianSchedule(opts)` POSTs a daily pipeline schedule.

- [ ] **Step 1: Write the failing test** `src/ci/guardian-job.test.ts`

Model on `src/ci/steward-job.test.ts`; read `templates/gitlab-ci/agentic.yml` and assert it contains a `kit:guardian-review:` job whose rule requires `$CI_PIPELINE_SOURCE == "schedule"` and `$KIT_RUN_GUARDIAN == "1"`, and that its script references `src/cli/guardian-daily.ts`.

- [ ] **Step 2: Run to verify failure**

Run: `npm test -- src/ci/guardian-job.test.ts`
Expected: FAIL.

- [ ] **Step 3: Add the jobs** to `templates/gitlab-ci/agentic.yml`

```yaml
kit:guardian-review:
  extends: .kit_node
  stage: sync
  variables:
    GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN
    GITLAB_HOST: gitlab.techtailors.net
  script:
    - node --experimental-strip-types "$KIT_AGENCY_ROOT/src/cli/guardian-daily.ts"
  rules:
    - if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_GUARDIAN == "1"
      when: always
    - when: never

kit:ensure-guardian-schedule:
  extends: .kit_node
  stage: sync
  script:
    - node --experimental-strip-types "$KIT_AGENCY_ROOT/scripts/ensure-guardian-schedule.ts"
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"
      when: manual
  allow_failure: true
```

- [ ] **Step 4: Create** `scripts/ensure-guardian-schedule.ts`

Model on `scripts/ensure-agent-members.ts` (env `GITLAB_TOKEN`, `CI_PROJECT_ID`, `CI_DEFAULT_BRANCH`, `GITLAB_HOST`; `--dry-run` flag). Export a pure payload builder for testing:

```ts
#!/usr/bin/env node
const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = process.env.CI_API_V4_URL || `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN || process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const PROJECT = process.env.CI_PROJECT_ID || "";
const REF = process.env.CI_DEFAULT_BRANCH || "main";
const CRON = "0 6 * * *";
const dryRun = process.argv.includes("--dry-run");

export function guardianSchedulePayload(ref = REF, cron = CRON) {
  return {
    description: "Daily guardian review (kit:guardian-review)",
    ref,
    cron,
    cron_timezone: "UTC",
    active: true,
    variables: [{ key: "KIT_RUN_GUARDIAN", value: "1" }],
  };
}

async function main() {
  if (!TOKEN) throw new Error("GITLAB_TOKEN required");
  if (!PROJECT) throw new Error("CI_PROJECT_ID required");
  const payload = guardianSchedulePayload();
  if (dryRun) { console.log(`would create schedule`, payload); return; }
  const res = await fetch(
    `${API}/projects/${encodeURIComponent(PROJECT)}/pipeline_schedules`,
    {
      method: "POST",
      headers: { "PRIVATE-TOKEN": TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const text = await res.text();
  if (res.status !== 201) throw new Error(`create schedule: ${res.status} ${text}`);
  console.log("created guardian schedule");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
```

- [ ] **Step 5: Write the test** `scripts/ensure-guardian-schedule.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { guardianSchedulePayload } from "./ensure-guardian-schedule.ts";

describe("guardianSchedulePayload", () => {
  it("creates a daily schedule gated by KIT_RUN_GUARDIAN", () => {
    const p = guardianSchedulePayload("main");
    expect(p.cron).toBe("0 6 * * *");
    expect(p.variables).toEqual([{ key: "KIT_RUN_GUARDIAN", value: "1" }]);
    expect(p.ref).toBe("main");
    expect(p.active).toBe(true);
  });
});
```

- [ ] **Step 6: Run tests and typecheck**

Run: `npm test -- src/ci/guardian-job.test.ts scripts/ensure-guardian-schedule.test.ts && npm run check:types`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add templates/gitlab-ci/agentic.yml scripts/ensure-guardian-schedule.ts src/ci/guardian-job.test.ts scripts/ensure-guardian-schedule.test.ts
git commit -m "feat(ci): add guardian-review schedule job and ensure-guardian-schedule"
```

---

## Phase 4 — Image, protector layer, publish

### Task 8: `layers/protector` and the `agency-guardian` image

**Files:**
- Create: `layers/protector/default.nix`
- Create: `layers/protector/SKILL.md`
- Create: `agents/agency-guardian/default.nix`
- Create: `agents/agency-guardian/flake.nix`
- Modify: `flake.nix` (`layerModules`, `roles`, checks)
- Modify: `scripts/ci-publish-agents.sh`
- Test: `flake.nix` check + `src/ci/publish-agents.test.ts`

**Interfaces:**
- Consumes: `layers.protector` (this task), `kit.layers.*`.
- Produces: image `agency-guardian` composing `[protector, unslop, agency]`; `ROLES` in `scripts/ci-publish-agents.sh` includes `guardian`.

- [ ] **Step 1: Write** `layers/protector/SKILL.md`

```markdown
# Protector

Use the `protector` binary to re-prove this project's violations.

- Inspect the backlog: read `.protector/expect.nix` (or `protector.expect.nix`).
- Verify a fix: `protector check --dir . --gate ci` — it writes
  `.protector/reports/sarif.json` and reports new/changed (`unexpected`) and
  no-longer-seen (`missing`) violations. A successful fix removes the entry
  from `expect.nix` and produces no `unexpected` findings.

Only run this when the MR's `protector check` CI result is missing or failed.
```

- [ ] **Step 2: Write** `layers/protector/default.nix`

```nix
# Protector: ships the `protector` binary and its usage skill.
# The binary is pinned from slopkit/protector (see flake.nix).
{ lib, layers, pkgs, protector, ... }:
{
  description = "Protector CLI binary + usage skill for the guardian agent.";
  skills = [
    { name = "protector"; path = ./SKILL.md; }
  ];
  # Expose the protector binary on the session PATH.
  # CONFIRM against the kit layer interface at rollout: some layers use
  # `packages = [ protector ];` or `environment.systemPackages`. Adjust to the
  # exact key the layer system reads for session binaries.
  packages = [ protector ];
}
```

- [ ] **Step 3: Write** `agents/agency-guardian/default.nix`

```nix
# agent.name = agency-guardian
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "guardian";
      description = "Agency guardian: daily protector-backlog review, spec + verified fix merge.";
    })
  ];
  agent.compose = [ layers.protector ];
}
```

- [ ] **Step 4: Write** `agents/agency-guardian/flake.nix`

```nix
{
  description = "rig agent: agency-guardian — daily protector-backlog review";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    protector.url = "git+https://gitlab.techtailors.net/slopkit/protector?ref=main";
  };

  outputs = { nixpkgs, kit, protector, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "guardian";
      description = "Agency guardian: daily protector-backlog review, spec + verified fix merge.";
      extraLayerModules = {
        protector = { lib, layers, pkgs, ... }: import ../../layers/protector/default.nix {
          inherit lib layers pkgs; protector = protector.packages.${"x86_64-linux"}.protector;
        };
      };
    };
}
```

> **Rollout note:** the exact `protector` flake output path (`protector.packages.${system}.protector`) must be confirmed against `slopkit/protector`'s `flake.nix`; it may be `protector.packages.${system}.default` or a published `protector-linux-amd64` generic package fetched instead. Resolve during rollout; the guardian works without the binary until then (CI-result path is primary).

- [ ] **Step 5: Register in `flake.nix`**

Add `protector = import ./layers/protector/default.nix;` to `layerModules` (alongside `brave-search`), add `guardian = "Agency guardian: daily protector-backlog review.";` to `roles`, and add a check that `agency-guardian` composes `protector` and no other role does (mirror the `agency-steward-layers` check).

- [ ] **Step 6: Add guardian to** `scripts/ci-publish-agents.sh`

```bash
ROLES=(scaffolder planner developer reviewer tester documenter steward guardian)
```

- [ ] **Step 7: Run the flake check and publish test**

Run: `nix build --no-link --inputs-from . '.#checks.x86_64-linux.agency-guardian-layers'` and `npm test -- src/ci/publish-agents.test.ts`
Expected: succeeds.

- [ ] **Step 8: Commit**

```bash
git add layers/protector agents/agency-guardian flake.nix scripts/ci-publish-agents.sh src/ci/publish-agents.test.ts
git commit -m "feat(agents): add agency-guardian image composing the protector layer"
```

---

## Phase 5 — Docs and rollout

### Task 9: Document the guardian

**Files:**
- Modify: `AGENTS.md`

- [ ] **Step 1: Add** a Guardian row to the agents table and a scheduling note

```markdown
| Guardian | Daily per enrolled project: rank the protector `.protector/expect.nix` backlog, open + merge one `kit::spec` MR (refactor-only, `kit::protector`); at `deploy-approved` verifies the fix resolves the violation and merges, else requests changes. |
```

Add the rollout note: each enrolled project runs `kit:ensure-guardian-schedule` once (manual, default branch) to create its daily cron, which triggers `kit:guardian-review`.

- [ ] **Step 2: Commit**

```bash
git add AGENTS.md
git commit -m "docs: document the guardian agent"
```

### Task 10: Publish, provision, schedule (manual, not TDD)

- [ ] **Step 1:** Run agency CI on `main` so `publish-agents` pushes `agency-guardian`; confirm `repo.slopkit.dev/agency-guardian:latest` exists.
- [ ] **Step 2:** Run `kit:ensure-agent-identities` then `kit:ensure-agent-members` on each enrolled project to create `kit-guardian` (group Maintainer + project Maintainer) and set `KIT_TOKEN_GUARDIAN` (unprotected).
- [ ] **Step 3:** Run `kit:ensure-guardian-schedule` on each enrolled project that also has a `.protector/expect.nix`.
- [ ] **Step 4:** Trigger one project's schedule and confirm a session `agency-guardian-<projectId>-<today>` is created and a `kit::spec` (+ `kit::protector`) MR is opened then merged.

---

## Self-Review Notes

- Spec coverage: role model (T1), identity/status/dispatch (T2), ACL + merge (T3), agent module (T4), skill (T5), session/CLI (T6), template + ensure (T7), layer + image + publish (T8), docs (T9), rollout (T10).
- Deviations from the spec, deliberate: the guardian session name uses `agency-guardian-<projectId>-<date>` (not `agency-<projectId>-<date>-guardian`) so the prune prefix `agency-guardian-<projectId>-` never collides with MR sessions (`agency-<projectId>-<mrIid>-<role>`).
- Ordering: Tasks 1–3 form one compilable unit — `ALL_AGENT_ROLES` (T1) makes `Record<AgentRole, …>` in `acl.ts` non-exhaustive until T3; keep them adjacent.
- The protector binary provisioning (T8) is the only rollout-uncertain step; the verify flow still works without it (CI result first).
