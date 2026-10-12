---
title: Operator agency lane, layer compose, and published image
status: "status::draft"
kind: task
parent: operator-role
spec: operator-agent
source_mr_iid: 38
split_from_mr_iid: 38
---
Parent epic: `operator-role` (MR !38). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M1 (source MR !36).

**Human decisions (2026-10-12, MR notes):**
1. OpenCode is the operator's work layer. No Flue process in the operator session.
2. OpenCode must be able to call the agency tools. The tool logic moves out of Flue into a shared
   module, and the operator reaches it through OpenCode's tool contract.

These overturn the SPEC's M1 line ("Flue remains the agent module; OpenCode is a tool … not a second
runtime") and the epic plan's "Flue stays the agent module" note on !38. Both need the same
correction; a `kit::task` should not absorb a spec-level change silently.

**Goal:** The operator runs OpenCode's ACP as its work service, the agency tool logic lives in a
Flue-free shared module that both the Flue tools and OpenCode tools adapt, `publish-agents` pushes
`repo.slopkit.dev/agency-operator:latest`, and the image answers a prompt and calls agency tools.

**Architecture:** Split each tool into a core function in `src/tools/core/` (no `@flue` import) and
two thin adapters: the existing `defineTool` wrappers stay in their current files
(`src/tools/*.ts`, `src/memory/tools.ts`) and delegate to the core, and new
`@opencode-ai/plugin` `tool({...})` wrappers live under `src/tools/opencode/`. `layers/agency`
declares the OpenCode adapters as layer `tools.<name>.source`, which `layers/opencode` installs as
`.opencode/tools/<name>.ts`. The operator lane composes `opencode` (+ `devenv` + `gitlab` + a
Flue-free toolkit layer) and takes OpenCode as its work service.

**Tech Stack:** Nix flakes + `slopkit/rig` layer compose, `@flue/runtime` `defineTool` (existing),
`@opencode-ai/plugin` `tool()` (new adapters), valibot, Node 26 `--experimental-strip-types`.

**Spec:** `.slopkit/specs/operator-agent/SPEC.md` (M1). Read it with this plan; the plan corrects its
"Flue is the agent" wording.

## Global constraints

- Node 26, strip-only TypeScript: no constructor parameter properties (ESLint
  `@typescript-eslint/parameter-properties` enforces this). `npm run check:types`, `npm run lint`,
  `npm test` must pass.
- Keep the Flue tool path byte-for-byte identical: same names, descriptions, valibot input schemas,
  and `step.do` call sequence. The refactor is a lift, not a behavior change.
- Nine existing roles keep Flue. `layers/agency` composes `flue` today and must keep doing so.
- Do not vendor rig internals: import kit layers from `slopkit/rig`.
- The operator's tool set is exactly the M1 ACL list in the SPEC. The OpenCode adapters respect that
  ACL (each core function already calls `isToolAllowed`).

## Decision record for the two questions the developer asked

- **Split or single MR: single, this MR.** The operator lane is useless without a tool surface, and
  the human linked the two in one breath. The Flue path stays identical, so landing both here is
  safe. (If the review wants a smaller diff, the split point is clean: `src/tools/core` + adapters +
  `layers/agency` tool sources is one deliverable, the operator lane files another. Do not open a
  second MR without the human asking.)
- **Which tools get OpenCode adapters: the operator's M1 ACL subset only.** The SPEC's M1 list is
  `mr.comment`, `mr.setStatus`, `mr.openDraft`, `mr.merge`, `git.pushBranch`, `spec.splitToPlans`,
  `session.transcripts`, `web.search`, all `memory.*`. Rationale: layer `tools` are not ACL-scoped;
  a layer that declares all adapters hands every OpenCode-composed role everything. Only the
  operator composes `opencode` today, so this is latent, not live, but the ACL exists to scope
  tools and the plan must not route around it. Add more adapters when a second OpenCode role lands,
  against that role's ACL row.

## Correction to the earlier plan's work-service claim

Two mechanisms matter, and the earlier plan got one wrong:

- `materialize.nix` / `lib.nix` `collectServices` keeps the **last** service with `work` in
  resolved compose order and sets `work = null` on the rest. So at runtime only one service carries
  a work block; `primary_work_service` (`session_services.rs`, iterating a `BTreeMap`) simply returns
  that one. Compose order, not the map's alphabetical order, decides which service keeps `work`, and
  it is *last wins*.
- A service whose `work` is stripped still runs and keeps its `ready` probe.
  `start_session_services` rolls back every service if one fails to become ready.

The developer's note reversed this ("`primary_work_service` returns the first with `work`, so
compose `opencode` before `flue`"). That would not work: `collectServices` has already removed the
`work` block from `flue` by then, and the map is name-sorted, so compose order cannot put Flue back
in the work slot. The reliable way to make a specific service the work service is the agent-level
override `agent.services.<name>.work = { kind = "http"; url = …; replay = true; }` (non-null wins,
folded last). This matters only if the operator kept Flue; under the human's decision it does not,
and the operator has a single work service (OpenCode) with no override.

---

## Task 1: Extract tool bodies into a Flue-free core

**Files:**
- Create: `src/tools/step.ts`
- Create: `src/tools/core/gitlab-actions.ts`, `src/tools/core/set-status.ts`,
  `src/tools/core/web-search.ts`, `src/tools/core/session-transcripts.ts`,
  `src/tools/core/memory.ts`
- Modify: `src/tools/gitlab-actions.ts`, `src/tools/set-status.ts`, `src/tools/web-search.ts`,
  `src/tools/session-transcripts.ts`, `src/memory/tools.ts` (become thin Flue adapters)
- Test: `src/tools/core/*.test.ts` (move or duplicate the existing `*.test.ts` so core is tested
  without Flue)

**Interfaces:**
- Produces: `src/tools/step.ts` exporting
  `export type StepRunner = { do: <T>(name: string, fn: () => Promise<T>) => Promise<T> };`
  and `export const noStep: StepRunner = { do: (_n, fn) => fn() };`
- Produces: each core module exports plain async functions, e.g.
  `runSetStatus(ctx: ToolContext, data: { to: MrStatus }, step: StepRunner): Promise<{ output: {...} }>`,
  `runComment(ctx, data, step)`, `runOpenDraft`, `runPushBranch`, `runSplitToPlans`, `runMerge`,
  `runWebSearch(ctx, data)`, `runSessionTranscripts(ctx, data, step)`, and the memory functions
  (`runMemoryRead`, `runMemoryWrite`, `runMemorySearch`, `runMemoryList`).
- Consumes: the existing `ToolContext` from `src/tools/types.ts` (unchanged).

- [ ] **Step 1: Add the step seam**

```ts
// src/tools/step.ts
export type StepRunner = {
  do: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
};

/** OpenCode has no durable step; core functions call this and move on. */
export const noStep: StepRunner = { do: (_name, fn) => fn() };
```

- [ ] **Step 2: Lift `set-status` into core (TDD around the seam)**

Move the `run` body of `createSetStatusTool` into
`runSetStatus(ctx, data, step)` in `src/tools/core/set-status.ts`, replacing every `step.do(a, b)`
with the injected `step.do(a, b)`. Keep `describeTransitions` and `allowedTargets` where the adapter
can reach them (export them). Then:

```ts
// src/tools/set-status.ts (adapter)
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import { runSetStatus, setStatusToolDescription, allowedTargets } from "./core/set-status.ts";

export function createSetStatusTool(role: AgentRole, ctx: ToolContext) {
  const targets = allowedTargets(role);
  if (targets.length === 0) throw new Error(`Role ${role} has no status transitions`);
  const toSchema = v.picklist(targets as [MrStatus, ...MrStatus[]]);
  return defineTool({
    name: "mr_set_status",
    description: setStatusToolDescription(role),
    input: v.object({ to: toSchema }),
    durable: true,
    run: ({ data, step }) => runSetStatus(ctx, { to: data.to as MrStatus }, step),
  });
}
```

Test: move `src/tools/..` existing assertions for round-budget and transition rejection into
`src/tools/core/set-status.test.ts`, calling `runSetStatus(ctx, { to }, noStep)` with a fake `ctx`.
Assert the `step.do` names and order via a recording `StepRunner` so durability stays pinned.

- [ ] **Step 3: Lift `gitlab-actions`, `web-search`, `session-transcripts`, memory the same way**

Same shape for each: body → `src/tools/core/<name>.ts`, `defineTool` wrapper stays in the old file
and delegates. `web-search`'s `braveSearch` is already Flue-free; move it and keep the export.
`session-transcripts` keeps `Pool` and the env DSN (`FLUE_DATABASE_URL`) inside the core function.
Memory: `src/memory/tools.ts` keeps `defineTool` wrappers, bodies move to `src/tools/core/memory.ts`.

- [ ] **Step 4: Run the suite**

Run: `npm run check:types && npm run lint && npm test`
Expected: PASS. No `@flue` import remains under `src/tools/core/`:
`! grep -r '@flue' src/tools/core/`.

- [ ] **Step 5: Commit**

```bash
git add src/tools/core src/tools/step.ts src/tools/*.ts src/memory/tools.ts
git commit -m "refactor(tools): extract Flue-free core shared by both harnesses"
```

---

## Task 2: OpenCode tool adapters and the layer tool sources

**Files:**
- Create: `src/tools/opencode/context.ts`, `src/tools/opencode/*.ts` (one per operator tool)
- Modify: `layers/agency/default.nix` (add `tools.<name>.source`), `package.json`
  (`@opencode-ai/plugin` devDependency + peerDependency)
- Test: `src/tools/opencode/context.test.ts`

**Interfaces:**
- Consumes: the core functions from Task 1 and `toolContextFromEnv` from `src/agents/shared.ts`.
- Produces: `src/tools/opencode/context.ts` exporting
  `export const operatorContext = (): ToolContext => toolContextFromEnv("operator");` — reuse the
  existing env-based builder (`src/agents/shared.ts:219`) rather than writing a new one. It already
  reads `GITLAB_TOKEN`/`GITLAB_HOST`/`CI_API_V4_URL`/`CI_PROJECT_ID`/`CI_MERGE_REQUEST_IID` and builds
  the GitLab client and the label/status helpers.
- Produces: `layers/agency` declares `tools."mr-comment".source`, `tools."mr-set-status".source`,
  etc. (one per adapter, filename = plugin key, matching `layers/slack-chat`'s pattern).

- [ ] **Step 1: Add the plugin types dependency (dev only)**

`@opencode-ai/plugin` is **not** needed at runtime in the layer: the `opencode` layer already
symlinks `@opencode-ai/plugin` into `.opencode/node_modules` and `.config/opencode/node_modules`
(`layers/opencode/plugin.nix`), which is how `layers/slack-chat/send-message.ts` resolves it with no
`package.json` change. But `src/tools/opencode/*.ts` lives under `src/**/*.ts`, so `npm run
check:types` (tsc) will type-check it. Add `"@opencode-ai/plugin"` to `devDependencies` only (same
version `layers/opencode/plugin/package.json` pins) and commit `package-lock.json`. Do not add it to
`peerDependencies`; the layer supplies it.

- [ ] **Step 2: Write the context helper (TDD)**

```ts
// src/tools/opencode/context.ts
import { toolContextFromEnv } from "../../agents/shared.ts";
import type { ToolContext } from "../types.ts";

/** The OpenCode session's ToolContext, built from the same env the Flue path uses. */
export const operatorContext = (): ToolContext => toolContextFromEnv("operator");
```

Test: with `CI_PROJECT_ID=7 CI_MERGE_REQUEST_IID=3` in the env, `operatorContext()` has
`role === "operator"`, `projectId === "7"`, `mrIid === 3`. This is a one-line delegate; the test pins
the role wiring.

- [ ] **Step 3: Write the adapters**

One file per tool, e.g.:

```ts
// src/tools/opencode/mr-comment.ts
import { tool } from "@opencode-ai/plugin";
import { runComment } from "../core/gitlab-actions.ts";
import { noStep } from "../step.ts";
import { operatorContext } from "./context.ts";

export default tool({
  description: "Post a comment on the current merge request.",
  args: { body: tool.schema.string().describe("Markdown comment body") },
  async execute(args) {
    const result = await runComment(operatorContext(), { body: args.body }, noStep);
    return JSON.stringify(result.output);
  },
});
```

Repeat for `mr_set_status`, `mr_open_draft`, `mr_merge`, `git_push_branch`, `spec_split_to_plans`,
`session_transcripts`, `web_search`, and the four memory tools, using each core function's real
signature. Each core function already enforces the ACL, so a disallowed call returns the same
`ToolNotAllowedError` surfaced as an error string.

- [ ] **Step 4: Declare the layer tools**

In `layers/agency/default.nix` add, mirroring `layers/slack-chat`:

```nix
tools = {
  "mr-comment".source = ../../src/tools/opencode/mr-comment.ts;
  "mr-set-status".source = ../../src/tools/opencode/mr-set-status.ts;
  # … one per adapter
};
```

- [ ] **Step 5: Verify opencode picks them up**

Run: `nix build --no-link --print-out-paths --inputs-from . '.#packages.x86_64-linux.agents-agency-developer'`
then inspect `compose.json`/the materialized `.opencode/tools/` to confirm the sources land. (This
proves the layer wiring before the operator lane exists.)

- [ ] **Step 6: Commit**

```bash
git add src/tools/opencode layers/agency/default.nix package.json package-lock.json
git commit -m "feat(tools): OpenCode adapters over the shared tool core"
```

---

## Task 3: The Flue-free operator toolkit layer

**Files:**
- Create: `layers/operator-kit/default.nix`
- Test: the root check in Task 4

**Interfaces:**
- Consumes: `layers.git` from `kit.layers`.
- Produces: a layer module with the `agency` toolkit minus Flue: secrets, DeepSeek models, sandbox,
  packages, `tools` sources, and an OpenCode-facing `AGENTS.md`.

- [ ] **Step 1: Write the layer**

`layers/operator-kit/default.nix` — copy `layers/agency/default.nix` and remove the Flue parts:

- `compose = [ layers.git ];` (no `flue`).
- Drop `services.flue.env.FLUE_DB_MODULE`, the `@slopkit/agency` `buildNpmPackage`/`agencyNpm`
  package, and the Flue-only secrets `FLUE_DATABASE_URL` / `FLUE_MODEL`.
- Keep `GITLAB_TOKEN`, `GITLAB_WEBHOOK_TOKEN`, `GITLAB_HOST` (default `gitlab.techtailors.net`),
  `KIT_MEMORY_GROUP` (default `slopkit`), `DEEPSEEK_API_KEY`, optional `OPENAI_API_KEY` /
  `ANTHROPIC_API_KEY`.
- Keep `models.default = "deepseek/deepseek-chat"` and the DeepSeek provider, so OpenCode's
  `opencode.json` gets a model and provider.
- Keep the sandbox network allow list (GitLab host, DeepSeek, OpenAI, Anthropic) and `fs.writeAllow`.
- Keep `pkgs.glab`, `ripgrep`, `gnused`, `gawk`, `diffutils`, `nodejs_26`. Do not add `pkgs.opencode`
  here; the `opencode` layer supplies it.
- Carry the same `tools.*.source` entries as `layers/agency` (Task 2), so the operator gets the
  OpenCode tool surface without composing the Flue tools.
- `AGENTS.md`: write an operator-facing file (OpenCode runtime, no Flue, say which project before
  acting). Do not reuse the MR-role `layers/agency/AGENTS.md`.
- Drop `contextEnv` (MR-shaped; the operator is not MR-driven) and the triggerProvider/triggers
  (M3's concern).

- [ ] **Step 2: Evaluate the layer alone**

Run: `nix eval --inputs-from . '.#layers-operator-kit-root'` (or build the `layers-*-root` package).
Expected: evaluates; no `services` in its exported layer.

- [ ] **Step 3: Commit**

```bash
git add layers/operator-kit/default.nix
git commit -m "feat: operator toolkit layer without Flue"
```

---

## Task 4: Operator lane, root wiring, and check

**Files:**
- Create: `agents/agency-operator/flake.nix`, `agents/agency-operator/default.nix`
- Modify: `flake.nix` (roles attrset, root `layerModules`, new check)
- Modify: `agents/avatars.nix` (add `operator`, optional)

**Interfaces:**
- Consumes: `layer-outputs.nix` (unchanged), `layers/operator-kit`, `kit.layers.opencode`,
  `kit.layers.gitlab`, `layers/devenv`.
- Produces: `packages.agents-agency-operator{,-root}` and the `catalogAgents` entry.

- [ ] **Step 1: Lane flake**

```nix
# agents/agency-operator/flake.nix
{
  description = "rig agent: agency-operator — chat-driven multi-repo orchestrator";
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };
  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "operator";
      description = "Agency operator: chat-driven multi-repo orchestrator.";
      extraLayerModules = {
        inherit (kit.layers) opencode gitlab;
        devenv = import ../../layers/devenv/default.nix;
        operator-kit = import ../../layers/operator-kit/default.nix;
      };
    };
}
```

- [ ] **Step 2: Lane module (does not import `role.nix`)**

`role.nix` composes `agency` (hence `flue`) and sets `services.flue.env.FLUE_AGENT_MODULE`, so the
operator uses its own module. The agent option names are `agent.name`, `agent.description`,
`agent.avatar`, `agent.compose` (verified in the materializer's agent schema).

```nix
# agents/agency-operator/default.nix
{ layers, ... }:
let avatars = import ../avatars.nix;
in {
  agent.name = "agency-operator";
  agent.description = "Agency operator: chat-driven multi-repo orchestrator.";
  agent.avatar = avatars.operator or "";
  agent.compose = [
    layers.unslop
    layers.operator-kit
    layers.gitlab
    layers.opencode
    layers.devenv
  ];
}
```

- [ ] **Step 3: Root wiring**

In `flake.nix`:
- Add `operator = "Agency operator: chat-driven multi-repo orchestrator.";` to the `roles` attrset.
- Add `operator-kit = import ./layers/operator-kit/default.nix;` to the root `layerModules` map.
- Add the check below.

- [ ] **Step 4: The check**

```nix
agency-operator-opencode = pkgs.runCommand "check-agency-operator-opencode"
  {
    inherit operator developer;             # bind via self.packages.… like other checks
    nativeBuildInputs = [ pkgs.jq ];
  }
  ''
    set -euo pipefail
    # Operator composes OpenCode and the Flue-free kit; developer keeps Flue.
    jq -e '.compose | index("opencode")'    "$operator/compose.json" >/dev/null
    jq -e '.compose | index("operator-kit")' "$operator/compose.json" >/dev/null
    jq -e '.compose | index("opencode") | not' "$developer/compose.json" >/dev/null
    # No Flue in the operator session.
    jq -e '.services.flue | not' "$operator/services.json" >/dev/null
    jq -e '.services.opencode.work.kind == "acp"' "$operator/services.json" >/dev/null
    jq -e '.mode == "service"' "$operator/harness.json" >/dev/null
    ! grep -rq FLUE_AGENT_MODULE "$operator"
    # The developer still has Flue: a shared-layer regression must fail here.
    jq -e '.services.flue.command == ["flue-agent-server"]' "$developer/services.json" >/dev/null
    # OpenCode tool surface landed.
    test -f "$operator/.opencode/tools/mr-comment.ts"
    touch "$out"
  '';
```

- [ ] **Step 5: Build**

Run: `nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-operator-opencode'`
and `nix build --no-link --print-out-paths '.#packages.x86_64-linux.agents-agency-operator' '.#packages.x86_64-linux.agents-agency-operator-root'`
Expected: PASS and both evaluate.

- [ ] **Step 6: Commit**

```bash
git add agents/agency-operator flake.nix agents/avatars.nix
git commit -m "feat: agency-operator lane on OpenCode with no Flue"
```

---

## Task 5: Lane B note and SPEC/epic correction (bookkeeping, not code)

**Files:**
- Modify (on the epic MR !38, not here): `.slopkit/plans/epics/operator-role/plan.md`,
  `.slopkit/specs/operator-agent/SPEC.md`

- [ ] **Step 1: Correct the SPEC M1 line** on !38: replace "Flue remains the agent module; OpenCode
      is a tool … not a second runtime" with "OpenCode is the operator's runtime and work service;
      the agency tools are shared between the Flue and OpenCode harnesses."
- [ ] **Step 2: Correct the epic's service decision** from "preferred: opencode beside flue" to
      "opencode is the work service; no Flue service in the operator session".
- [ ] **Step 3: Adjust lane B** (`operator-role-and-acl`) — the operator is a `KitRole`, its tools
      reach OpenCode through the shared core, and the ACL row is the operator's M1 list.

This task has no code and no CI check; it is a reminder so the plan of record stops contradicting
this MR. If the human prefers, fold these edits into !38 directly.

---

## Acceptance

- [ ] `npm run check:types`, `npm run lint`, `npm test` pass; no `@flue` import under
      `src/tools/core/`.
- [ ] Flue tools behave identically (existing tests pass unchanged except import paths).
- [ ] `layers/agency` and `layers/operator-kit` both declare the OpenCode tool sources.
- [ ] `.#checks.x86_64-linux.agency-operator-opencode` passes with the assertions above.
- [ ] `agents-agency-operator` and `…-root` evaluate; `publish-agents` picks up the directory with no
      `scripts/ci-publish-agents.sh` edit.
- [ ] A session from the image answers a prompt and runs an agency tool (manual smoke, after the
      identity/ACL work in lane B gives the operator its rights).

## Sequencing

The operator image's tool surface needs Task 1 + 2 (shared core + adapters) and lane B's
identity/ACL (so the operator's `KitRole` exists and `isToolAllowed` has a row). Land lane B's
identity change with or before this MR, or the image runs with an unregistered role. Do not publish
and run a tool-less image.
