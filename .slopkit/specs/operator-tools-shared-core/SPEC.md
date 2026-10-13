# Operator tools: one shared core, reached by OpenCode and by Flue

The operator's session runs **OpenCode as its work service and no Flue** (decided on MR !42,
2026-10-12). Every agency tool today is a Flue tool: eighteen files under `src/tools/` and
`src/memory/` do `import { defineTool } from "@flue/runtime"`, and Flue is what mounts them into a
session. The operator composes no `flue` layer, so it loads none of them. The lane task (!42) shipped
an image that can chat and nothing else; lane B (!43) gives the operator a role, an identity, and an
ACL row, but no mountable tools. This spec closes that gap: the operator's tools move into a
Flue-free core, and OpenCode reaches them through its own adapter shape.

Source: MR !42 notes (wsosnowski, 2026-10-12): *"Opencode should be able to call agency tools as
well. They might need to move out of flue and have a shared module somewhere."* The developer's
design (same thread) is the spine; the planner corrected three of its facts (recorded below).

## What "the same tools, two harnesses" actually requires

Rig has two tool contracts and the agency tools are written against the wrong one for the operator:

- **Flue** — `defineTool({ name, description, input, durable, run })` from `@flue/runtime`. What all
  of `src/tools/*.ts` and `src/memory/tools.ts` use today. Mounted by `mountAgentRuntime` →
  `useTool`.
- **OpenCode** — `tool({ description, args, execute })` from `@opencode-ai/plugin`. What a Rig
  layer's `tools.<name>.source` expects. `layers/opencode` collects the composed layer `tools`
  attrset, writes each source to `.opencode/tools/<name>.ts`, and generates a `kit-tools.ts` plugin
  that re-exports them. Reference implemented layer: `slopkit/rig` `layers/slack-chat/default.nix`
  (`tools."slack-send-message".source = ./send-message.ts`) and its `send-message.ts`.

`layers/agency` declares **no** `tools.*` today, so an operator with `opencode` composed gets an
empty tool surface. That is the gap.

The tool *logic* — GitLab REST calls, label math, memory paths, the transcripts SQL — has nothing to
do with Flue. Only the wrapper does. So split the logic from the wrapper and give each harness its
own thin wrapper over one shared body.

## Design

### 1. `src/tools/core/` — Flue-free bodies (new)

Move each tool's implementation into a plain async function with no `@flue/runtime` import:

```ts
export async function setStatus(
  ctx: ToolContext,
  args: { to: MrStatus },
  step: StepRunner,
): Promise<{ from: MrStatus; to: MrStatus; sideEffects: readonly string[] }> { … }
```

- `gitlab-actions.ts` (`mr_comment`, `mr_open_draft`, `git_push_branch`, `mr_merge`,
  `spec_split_to_plans`), `set-status.ts`, `web-search.ts`, `session-transcripts.ts`, and
  `src/memory/tools.ts` all move their bodies here. Dependencies already arrive through `ctx`
  (`GitLabClient`, `getCurrentLabels`, `getLabelEvents`, `applyStatusChange`) or as parameters (the
  `pg` `Pool`, `fetch`), so this is a lift, not a rewrite.
- What stays behind in the original files is the `defineTool` wrapper: build the valibot `input`,
  call the core function, return its output. Same tool names, descriptions, and schemas.
- A test asserts no file under `src/tools/core/` imports `@flue`, so the seam does not erode.

### 2. `src/tools/step.ts` — the one real coupling (new)

Flue tools call `step.do(name, fn)` for durable replay (a dozen call sites, e.g.
`src/memory/tools.ts` `step.do("write", …)`, `set-status.ts` `step.do("labels"/"status")`). OpenCode
has no `step`. Inject it instead of importing it:

```ts
export type StepRunner = { do: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
export const noStep: StepRunner = { do: (_name, fn) => fn() };
```

Core functions take a `StepRunner`; the Flue wrappers pass the real `step`, the OpenCode adapters pass
`noStep`. Durability stays a Flue property and the Flue path is behavior-identical — the existing
tests are the proof.

### 3. `src/tools/opencode/` — adapters for the operator's M1 subset (new)

One `@opencode-ai/plugin` `tool({...})` per tool the operator holds:

```ts
import { tool } from "@opencode-ai/plugin";
import { toolContextFromEnv } from "@slopkit/agency/runtime"; // or the relative path
import { comment } from "../core/gitlab-actions.ts";
import { noStep } from "../step.ts";

export default tool({
  description: "…same wording as the Flue tool…",
  args: { body: tool.schema.string().describe("…") },
  async execute(args) {
    const ctx = toolContextFromEnv("operator");
    const out = await comment(ctx, { body: args.body }, noStep);
    return typeof out === "string" ? out : JSON.stringify(out);
  },
});
```

- **Scope: the operator's M1 ACL subset only.** `mr.comment`, `mr.setStatus`, `mr.openDraft`,
  `mr.merge`, `git.pushBranch`, `spec.splitToPlans`, `session.transcripts`, `web.search`, and
  `memory.*`. Not all eighteen. Layer `tools` are not ACL-scoped — declaring all of them would hand
  every OpenCode-composed role everything — and only the operator runs OpenCode today, so this is
  latent, but the ACL exists to scope tools and the split must not route around it. Widening later is
  adding rows.
- Reuse `toolContextFromEnv(role, opts)` as `toolContextFromEnv("operator")`; do not write a new
  env→context builder. It currently lives in `src/agents/shared.ts`, which is a Flue module, so move
  it (and only it) into a Flue-free `src/tools/context.ts` and re-export it from `shared.ts` — an
  adapter that imports it from `shared.ts` would drag `@flue/runtime` into the OpenCode session.
- `@opencode-ai/plugin` needs no `peerDependency`: the `opencode` layer symlinks it into
  `.opencode/node_modules` at materialize (that is how `slack-chat` resolves it with no
  `package.json` change). It **does** need a `devDependency`, because `src/tools/opencode/*.ts` is
  under `src/**/*.ts` and `tsc` checks it.
- The operator's `mr_set_status` adapter is the one with behavior of its own: it skips
  `canTransition` and the round budget, and applies `sideEffectsFor(from, to)` — the same side-effect
  table, so undraft/approve/GitLab-approve still fire. Its description states plainly that the
  operator may set any status: its authority is the token, not a state-machine edge. `from` still has
  to be a recognizable `status::*` label, because `applyStatusChange` is a read-modify-write on the
  fetched MR.

### 4. `layers/agency/default.nix` — declare the adapters as layer tools

Add the operator subset as `tools.<name>.source` entries pointing at `src/tools/opencode/*.ts`, so
every role that composes `layers/agency` collects them (only the operator runs OpenCode today). Name
each key after its OpenCode tool filename (`slack-send-message` is the precedent); the file
installed is `.opencode/tools/<name>.ts`.

### 5. What does not change

- `src/tools/acl.ts` and `src/tools/create-tools.ts` keep their current shape. The ACL row for the
  operator is lane B's (!43); this spec consumes it as the scope list.
- `layers/operator-kit` stays as it is. It has no `tools` block today; if the operator's adapters are
  declared on `layers/agency`, the operator already composes `operator-kit` (not `agency`), so the
  plan must confirm whether the adapters land on `layers/agency` (reached by `operator-kit`'s own
  `tools` re-export), on `layers/operator-kit`, or both. **Open question — see Risks.**
- The Flue path for the eight MR roles is behavior-identical. This is a lift plus a new wrapper, not
  a port.

## Delivery shape

- Size: medium-large (touches ~18 files, one layer, one devDependency)
- Shape: single task
- Rationale: the operator's tool surface is useless half-migrated, and the Flue path must stay green
  throughout, so it lands as one reviewable unit. One tool per MR would multiply full agent loops for
  no isolation benefit.

## Acceptance

- `npm run check:types`, `npm run lint`, `npm test` pass; the existing Flue tool tests change only
  where an import path moved.
- No `@flue` import anywhere under `src/tools/core/` (asserted).
- The operator's adapters appear in the materialized `.opencode/tools/` for the operator session
  root, and the operator's ACL subset is exactly the set of adapters declared (no more).
- An operator session can call `mr_comment` and `memory_write` end to end.

## Risks

- **Where the adapters are declared.** Resolved on implementation (2026-10-13): declared on
  `layers/operator-kit`, not `layers/agency`. The pinned rig shows `layers/opencode/files.nix`
  writes each `tools.<name>.source` as a standalone `.opencode/tools/<name>.ts` file, so adapters
  import the shared bodies through the bare `@slopkit/agency/...` specifier; `operator-kit` copies
  the Flue-free source tree into `$HOME/.opencode/node_modules/@slopkit`. The operator never
  composes `layers/agency` (CI asserts it), so a declaration there would never reach the session.
  See the sibling task plan for the full reasoning.
- **`@opencode-ai/plugin` version.** The adapters type-check against the layer's copy. Adding it as
  a `devDependency` pulls `@opencode-ai/sdk`/`@ai-sdk/*` into `package-lock.json` and changes every
  `buildNpmPackage` `npmDepsHash`, so the repo carries a type-only structural shim
  (`src/opencode-plugin-shim.d.ts`) pinned to the layer's `1.18.25` instead. Bump it with the layer.
- **Durability boundary.** Moving `step.do` behind `StepRunner` is the only behavior-bearing change.
  If a core function starts relying on replay ordering, the Flue path changes. Keep core functions
  pure and side-effect-through-`step`.
- **Two OpenCode tool sets drifting.** Declaring adapters for all roles later would duplicate the
  ACL. Keep the declared set equal to the ACL subset, and make that the assertion.
