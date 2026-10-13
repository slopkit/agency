---
title: Operator tools move to a shared Flue-free core with OpenCode adapters
status: "status::ready"
kind: task
parent: operator-role
spec: operator-tools-shared-core
source_mr_iid: 42
split_from_mr_iid: 42
---
Parent epic: `operator-role` (MR !38). SPEC: `.slopkit/specs/operator-tools-shared-core/SPEC.md`.

**Outcome:** the operator's agency tools move out of Flue into a Flue-free core, and OpenCode reaches
them through `@opencode-ai/plugin` `tool({...})` adapters declared as layer `tools.<name>.source`. Only
the operator's M1 tool subset moves; the eight Flue roles keep their `defineTool` wrappers and
behavior. After this, the operator session (task A's lane, `!42`) actually holds tools.

**Why this exists.** The operator runs OpenCode as its work service and composes no `flue` layer
(human decision, `!42`). Every tool under `src/tools/` and `src/memory/` does
`import { defineTool } from "@flue/runtime"`, so the operator loads none of them. The ACL row landed
by `!43` is the contract; this task makes it real.

**Not the same as `!43`.** `!43` ships the role, identity, session helpers, the ACL row, and
`AGENTS.md`. This task ships the tool core, the step seam, the adapters, and the layer wiring. Land
both on this branch (`plan/operator-role-and-acl`) per the human's 2026-10-13 instruction.

**Files.** New: `src/tools/step.ts`, `src/tools/core/*.ts`, `src/tools/opencode/*.ts`.
Changed: `src/tools/gitlab-actions.ts`, `src/tools/set-status.ts`, `src/tools/web-search.ts`,
`src/tools/session-transcripts.ts`, `src/memory/tools.ts`, `layers/agency/default.nix`,
`package.json`. Tests: the existing tool tests (import paths move; behavior must not) plus one new
guard test.

## 1. `src/tools/step.ts` — the step seam (new)

Flue tools call `step.do(name, fn)` for durable replay (`set-status.ts`, `gitlab-actions.ts`,
`memory/tools.ts`). OpenCode has no `step`. Inject it:

```ts
export type StepRunner = {
  do: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
};
export const noStep: StepRunner = { do: (_name, fn) => fn() };
```

Core functions take a `StepRunner`; Flue wrappers pass the real `step`, OpenCode adapters pass
`noStep`. Durability stays a Flue property. Keep `step` the **last** parameter so call sites read
`fn(ctx, args, step)`.

## 2. `src/tools/core/` — Flue-free bodies (new)

Move each tool body into a plain async function with **no** `@flue/runtime` import:

- `src/tools/core/gitlab-actions.ts` — `comment`, `openDraft`, `pushBranch`, `merge`,
  `splitToPlans`. Keep the pure helpers they need (`attachSessionFooter`, `projectRoot`) with them.
- `src/tools/core/set-status.ts` — `setStatus(ctx, { to }, step)`; also export
  `sideEffectsFor`-based apply and the operator variant **`setStatusAny(ctx, { to }, step)`**:
  any `STATUS` target, no `canTransition`, no round-budget check, `applyStatusChange({ from, to,
  sideEffects: sideEffectsFor(from, to) })`, `from` read from a recognizable `status::*` label. Its
  description states the operator may set any status: its authority is the token, not a
  state-machine edge. This is the `!43` hand-off requirement — implement it here, once, in core.
- `src/tools/core/web-search.ts` — `webSearch` (already mostly pure; the `braveSearch` helper stays).
- `src/tools/core/session-transcripts.ts` — the SQL and the query body, taking the injected
  `QueryFn`/`Pool` as today.
- `src/tools/core/memory.ts` — the four memory bodies from `src/memory/tools.ts`.

`ToolContext` stays the seam for GitLab/`getCurrentLabels`/`getLabelEvents`/`applyStatusChange`, so
this is a lift, not a rewrite. Where a body currently calls `assertAllowed(ctx, name)`, keep the
call — same ACL enforcement, now shared by both adapters.

### The Flue wrappers stay

Each existing `createXTool(ctx)` keeps its name, description, and valibot schema, and becomes:

```ts
export function createCommentTool(ctx: ToolContext) {
  return defineTool({
    name: "mr_comment",
    description: "…",           // unchanged
    input: v.object({ body: v.string() }),
    durable: true,
    async run({ data, step }) {
      return { output: await comment(ctx, { body: data.body }, step) };
    },
  });
}
```

Behavior-identical: the existing tests must pass unchanged except for import paths. If a test needs
a behavioral change, stop and re-read — that means the lift moved logic.

## 3. `src/tools/context.ts` — move `toolContextFromEnv` out of the Flue module (new)

`toolContextFromEnv(role, opts)` currently lives in `src/agents/shared.ts`, which is a Flue module
(`"use agent"`, `import { useTool, … } from "@flue/runtime"` at the top). An OpenCode adapter that
imports it from there drags Flue into the adapter's import graph — the exact thing this task exists
to avoid.

Move `toolContextFromEnv` (and only it) into a **new Flue-free** `src/tools/context.ts`. Its
transitive deps are already Flue-free (`createGitLabClient` in `src/gitlab/client.ts`, labels,
`src/roles.ts`, `src/config/model.ts`), so this is a move, not a rewrite. `src/agents/shared.ts`
re-exports it (`export { toolContextFromEnv } from "../tools/context.ts";`) so every existing
importer and test keeps working unchanged. The adapters import from `../context.ts`.

`ToolContext` already lives in the Flue-free `src/tools/types.ts`; no move needed there.

## 4. `src/tools/opencode/` — adapters for the operator's M1 subset (new)

One `@opencode-ai/plugin` adapter per operator tool, modeled on
`slopkit/rig` `layers/slack-chat/send-message.ts`:

```ts
import { tool } from "@opencode-ai/plugin";
import { toolContextFromEnv } from "../context.ts";
import { comment } from "../core/gitlab-actions.ts";
import { noStep } from "../step.ts";

export default tool({
  description: "Post a comment …",           // same wording as the Flue tool
  args: { body: tool.schema.string().describe("…") },
  async execute(args) {
    const ctx = toolContextFromEnv("operator");
    const out = await comment(ctx, { body: args.body }, noStep);
    return JSON.stringify(out);              // OpenCode tools return a string
  },
});
```

- **Scope: the operator's M1 ACL subset only** (`operator-tools-shared-core` is the name; the
  subset is the `operator` row in `src/tools/acl.ts`): `mr.comment`, `mr.setStatus`, `mr.openDraft`,
  `mr.merge`, `git.pushBranch`, `spec.splitToPlans`, `session.transcripts`, `web.search`,
  `memory.*`. Layer `tools` are not ACL-scoped, so declaring more would hand every OpenCode-composed
  role everything. One file per tool, named after its tool (the layer key and the filename must
  match; `slack-send-message` is the precedent).
- **Import `@flue`-free only.** Every adapter's import chain must stay off `@flue/runtime`: the
  context from `src/tools/context.ts` (§3), the bodies from `src/tools/core/` (§2), the step from
  `src/tools/step.ts` (§1). The guard test in §6 asserts this transitively, not just for `core/`.
- The operator's `mr_set_status` adapter calls `setStatusAny` (core §2), not `setStatus`.
- `@opencode-ai/plugin` needs a `tsc`-visible type source under `src/**/*.ts`; the repo supplies it
  through `src/opencode-plugin-shim.d.ts` rather than a `devDependency` (see the Resolved note in
  §5). The `opencode` layer symlinks the real package into `.opencode/node_modules` at materialize.
  Keep the shim's version comment in step with the layer.

## 5. `layers/agency/default.nix` — declare the adapters

Add `tools."<name>" = { description = …; source = ./…/opencode/<name>.ts; };` for the subset.

**Confirm the placement before editing** (the spec's first open risk): the operator composes
`layers/operator-kit`, not `layers/agency`, and `operator-kit` is a Flue-free copy. Read
`layers/operator-kit/default.nix` and how the opencode layer collects `tools`: either the adapters
also need to be declared on `operator-kit`, or `operator-kit` must re-export `agency`'s `tools`.
The wrong placement silently yields an empty surface again — the exact bug this task fixes. State
the choice in a one-line comment at the call site.

**Resolved (developer, 2026-10-13) — read before re-deriving this.** The adapters are declared on
`layers/operator-kit`. Reading the pinned rig settles it:

- `layers/opencode/files.nix` emits `sourceFiles = .opencode/tools/<name>.ts`, and
  `modules/agent/materialize.nix` writes each one with `printf '%s' <content>` — a **standalone
  file**, not a copied tree. So an adapter cannot import a sibling source file by relative path;
  the `slack-chat/send-message.ts` reference works only because it imports nothing but
  `@opencode-ai/plugin` from `.opencode/node_modules`.
- The operator never composes `layers/agency` (CI asserts it in `check-agency-operator-opencode`),
  so a `tools.*` block there would never reach the session. Declaring on `operator-kit` is the only
  placement that works.
- The adapters therefore import the shared bodies through the bare specifier
  `@slopkit/agency/...` (resolved from `$HOME/.opencode/node_modules`), and `operator-kit` adds a
  `copies.".opencode/node_modules/@slopkit"` generator entry plus a `buildNpmPackage` installing
  the Flue-free source tree there. `operator-kit` is last in the operator's compose list, so its
  copy runs after the opencode layer's and merges into `node_modules` rather than replacing it.
- `@opencode-ai/plugin` is **not** added as a devDependency: it would pull `@opencode-ai/sdk` and
  `@ai-sdk/*` into `package-lock.json`, changing the `npmDepsHash` of every `buildNpmPackage`
  derivation in the repo. `src/opencode-plugin-shim.d.ts` is the type-only equivalent (structural,
  no `zod` dependency), pinned to the layer's `1.18.25`.

## 6. Guard tests

- **No Flue in core:** a test walks `src/tools/core/**` and `src/tools/opencode/**` and asserts no
  file contains `@flue/runtime` (or a `defineTool` import). The adapter check should be transitive —
  follow the local import graph from each adapter and fail if it reaches `src/agents/shared.ts` or
  `@flue`. This is what keeps the seam.
- **Adapter set equals the ACL subset:** assert the set of adapter files (or the layer `tools`
  keys) equals `toolsAllowedForRole("operator")` mapped to tool names. This fails if either side
  drifts.
- **Operator setStatus is ungated:** `setStatusAny` accepts `status::draft → status::approved` and
  applies `sideEffectsFor` — mirror the `!43` acceptance at the core level, since that row now has a
  real implementation.
- Existing tool tests: unchanged except import paths.

## Acceptance

- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.
- [ ] No `@flue` import anywhere under `src/tools/core/`, and no adapter's transitive import chain
  reaches `@flue/runtime` or `src/agents/shared.ts` (asserted).
- [ ] `toolContextFromEnv` lives in the Flue-free `src/tools/context.ts` and `src/agents/shared.ts`
  re-exports it; existing importers and tests are unchanged.
- [ ] `src/tools/opencode/` adapters exist for exactly the `operator` ACL subset, and
  `layers/agency` (and/or `operator-kit`) declares them as `tools.<name>.source`.
- [ ] The Flue path is behavior-identical: every existing tool test passes; git diff on
  `src/tools/*.ts` outside `core/` shows wrappers only.
- [ ] `setStatusAny` skips the state machine and the round budget and still applies
  `sideEffectsFor(from, to)`.
- [ ] An operator session's materialized root contains `.opencode/tools/<name>.ts` for each adapter.
- [ ] `@opencode-ai/plugin` resolves for `tsc` via `src/opencode-plugin-shim.d.ts` (pinned to the
      layer's `1.18.25`), **not** as a `devDependency` — see the Resolved note in §5 on why the
      dependency was rejected (`npmDepsHash` churn across every `buildNpmPackage`).

## Verification for the developer

1. `npm run check:types` → `npm run lint` → `npm test`.
2. `grep -rn "@flue" src/tools/core src/tools/opencode` returns nothing.
3. `grep -n "@flue" src/tools/context.ts src/tools/step.ts src/tools/types.ts` returns nothing.
4. `git diff --stat src/tools` — `core/`, `opencode/`, and `context.ts` are new; the old files are
   thin.
5. If nix is available, build the operator root and list `.opencode/tools/`. If not, say so rather
   than implying it passed — CI and a live session are the gate (task A's review set that precedent).

## Risks

- **Empty surface again.** Wrong layer placement makes the operator's tools silently absent. Confirm
  §5 against `layers/operator-kit` and the opencode layer's `tools` collection before writing it.
- **Flue leaks back in through the context.** Importing `toolContextFromEnv` from
  `src/agents/shared.ts` would pull `@flue/runtime` into every adapter. §3 exists to prevent that;
  the transitive guard test in §6 is what proves it.
- **Durability boundary.** The `StepRunner` change is the only behavior-bearing move. Keep core
  functions pure and side-effect-through-`step`; do not let replay ordering depend on OpenCode.
- **Plugin version drift.** `tsc` passes against the shim's structural types; the session resolves
  against the layer's real copy. Keep the shim's version comment in step with the layer.

## Out of scope

The operator's role/identity/ACL/session helpers and `AGENTS.md` (`!43`, same branch, already
implemented). The group-Owner grant and `operatorCreateEnv` (M2). Subscriptions (M3). `session.stop`
(M4). No changes to the eight Flue roles beyond the wrapper lift.
