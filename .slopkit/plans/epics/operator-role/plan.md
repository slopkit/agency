---
title: Operator role exists and runs
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
mr_iid: 38
---
**What to build:** A `kit-operator` identity with an avatar and PAT CI var, an OpenCode layer composed into the operator's Rig session root, an operator ACL, and the published image `repo.slopkit.dev/agency-operator:latest`. After this milestone the operator is creatable by hand with the runtime CLI and can answer a prompt about any project the token sees.

**Blocked by:** None. Can start immediately.

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M1 (MR !36). Answers to the four sizing questions are in the MR notes (2026-10-12T11:01).

## Delivery shape

- Size: medium
- Shape: epic + tasks (2 tasks when this MR merges)
- Rationale: two separately testable slices — (A) the token/Nix layer and image exist and a session runs OpenCode, (B) the role/ACL/identity is wired into TypeScript — that a developer can land independently. Both ship the same epic; neither is useful alone, but A needs Nix evaluation and image publishing while B is a pure TS change, so one task per lane keeps each review small.

## Decisions locked here

The spec and the draft plan already settled the hard calls. They are repeated once so the developer does not relitigate them:

1. **`operator` is a `KitRole`, not an `AgentRole`.** It goes into `ALL_KIT_ROLES` and `AGENT_IDENTITIES`; it must **not** go into `ALL_AGENT_ROLES` or `roleFromLabels`. `roleFromLabels` returns `AgentRole | null`, so it can never name the operator — `resolveDispatchRoles` exclusion is structural, not a runtime check.
2. **OpenCode layer name is confirmed: `opencode`.** Verified against pinned `slopkit/rig` (`git+…?ref=main` at `f0574fad`, `layers/opencode/default.nix`). It provides `pkgs.opencode`, a generated `~/.config/opencode` + `.opencode` config with the plugin, `lifecycle.keepPaths = ["~/.local/share/opencode"]`, and — this is the part the draft plan did not know — **`services.opencode`**, an ACP session service on `127.0.0.1:4096` (`command = ["bash", "./harness/opencode/acp.sh"]`, `ready = { tcp = "127.0.0.1:4096"; timeoutMs = 60000; }`, `work.kind = "acp"`). The layer is *not* a bare CLI. The plan must say how this service coexists with `services.flue`, which every role already runs. Decision below.
3. **No `src/agent/opencode.ts`.** Flue stays the agent module; OpenCode is composed as a layer, exactly the way the tester composes `agent-browser`.
4. **Layer compose: `opencode` + `devenv` + `gitlab`,** on top of `role.nix`'s `unslop` + `agency`. DeepSeek is already the default model (`layers/agency/default.nix` `models.default`); no override.
5. **`@kit-operator` mention is the only label-free dispatch path.** `parseKitMentions` → `roleFromKitUsername` → `identityForRole` → `isKitRole`. Once `operator` is in `ALL_KIT_ROLES` and has an identity, this works with no code change in `src/dispatch/`.

## The OpenCode service question (settle before task A is written)

The layer declares `services.opencode` unconditionally in `compose`. **Settled (2026-10-12, MR !42 notes):** `opencode` **is** the operator's work service and there is no Flue service in the operator's session at all. This overturns the earlier "preferred" note below and the SPEC's M1 line; both were corrected. The operator composes its own toolkit layer (`layers/operator-kit`) instead of `layers/agency`, because the latter composes `flue` and there is no way to take a layer's packages while dropping its services.

- **Decided:** no `flue` in the operator's compose; `services.opencode` (`work.kind = "acp"`) is the only work service. Task A's `flake.nix` check asserts `services.flue` is absent, `services.opencode.work.kind == "acp"`, and no `FLUE_AGENT_MODULE` anywhere in the operator root, so a regression fails CI instead of a session.
- **Superseded:** the old "preferred: `services.opencode` beside `services.flue`" outcome. The runtime supports two services (a `BTreeMap`, so only one keeps `work`, but both run), so this was a product choice, not a runtime limit. The human chose OpenCode-only.
- **Tool surface:** the operator's tools reach OpenCode through a shared core module, split out into a sibling task. See the operator plan set.

Record the outcome as a one-line comment in `agents/agency-operator/default.nix` so the choice is visible at the call site.

## Task A — Operator agent lane, layer compose, and the published image

Nix only. No TypeScript behaviour change beyond what is needed to resolve.

**Files.**

- `agents/agency-operator/flake.nix` (new) — copy `agents/agency-tester/flake.nix` shape. Inputs `nixpkgs`, `kit`. `extraLayerModules`:
  ```nix
  {
    inherit (kit.layers) opencode gitlab;
    devenv = import ../../layers/devenv/default.nix;
  }
  ```
  `role = "operator"`, a one-line `description`.
- `agents/agency-operator/default.nix` (new) — does **not** import `../role.nix` (that composes `layers.agency` → `flue`). Sets `agent.name`/`description`/`avatar` directly, with `agent.compose = [ layers.unslop layers.operator-kit layers.gitlab layers.opencode layers.devenv ];`.
- `agents/avatars.nix` — add `operator = "https://agency.slopkit.dev/avatars/<name>.png";`.
- `flake.nix` (repo root) — add `operator = "…"` to the `roles` attrset (line ~26) so `packages.agents-agency-operator{,-root}`, the `catalogAgents` workspace entry, and `publish-agents` all pick it up with **no special-casing**. Add `operator-kit = import ./layers/operator-kit/default.nix;` and `opencode` to the root `layerModules` map — `opencode` is **required**, because `catalogAgents` evaluates each role's `default.nix` against the root `layerModules`. New `checks` entry:
  - `agency-operator-opencode`: `jq -e '.compose | index("opencode")' operator/compose.json`, `jq -e '.compose | index("operator-kit")' operator/compose.json`, `jq -e '.compose | index("opencode") | not' developer/compose.json`; assert `services.flue` is **absent** from `operator/services.json` and `.services.opencode.work.kind == "acp"`; assert `harness.json` `mode == "service"`; assert no `FLUE_AGENT_MODULE` in the operator root; and assert the developer root still has `services.flue.command == ["flue-agent-server"]`.
- `agents/role-outputs.nix` — **no change expected**; `opencode` arrives through `extraLayerModules`. Touch it only if the root `flake.nix` needs a new input (it should not: `opencode` is already in `kit.layers`).
- `scripts/ci-publish-agents.sh` — **no change.** `./rig publish --all` walks every `agency-*` directory and the root catalog; the new dir is picked up by name.

**Note for the developer:** `agents/agency-operator/default.nix` says `agent.name = "agency-${role}"` comes from `role.nix`; the directory name must match the image name (`agency-operator`), which the `rig push`/publish greps assume. Do not rename the directory.

**Acceptance (A).**

- [ ] `nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-operator-opencode'` passes.
- [ ] `nix build --no-link --print-out-paths '.#packages.x86_64-linux.agents-agency-operator'` and `…-root` both evaluate.
- [ ] The operator compose contains `opencode`, `devenv`, `gitlab`; the developer compose does not gain `opencode`.
- [ ] The operator Flue service env still points `FLUE_AGENT_MODULE` at `/lib/node_modules/@slopkit/agency/src/agents/operator.ts` (only resolvable once task B adds the file — sequence A's check to tolerate the file arriving in B, or land A and B on the same branch; see "Sequencing").
- [ ] `publish-agents` on the default branch publishes `repo.slopkit.dev/agency-operator:latest` with no `scripts/ci-publish-agents.sh` edit.

## Task B — Identity, role, ACL, operator setStatus, session-name helper

TypeScript only.

**Correction (2026-10-12, MR !42):** the operator is a `KitRole`, its tools reach OpenCode through the shared core module (sibling task to the lane task), and its ACL row is the operator's M1 list. There is **no** `src/agents/operator.ts` and no `FLUE_AGENT_MODULE` for the operator — the lane runs OpenCode as its work service (see "The OpenCode service question"). Anything below that assumes a Flue agent module for the operator is stale.

**Files.**

- `src/gitlab/labels.ts` — **no change**: `operator` must not be an `AgentRole`.
- `src/roles.ts` — add `OPERATOR_ROLE = "operator" as const`, `type OperatorRole`, extend `KitRole = AgentRole | StewardRole | OperatorRole`, and add `OPERATOR_ROLE` to `ALL_KIT_ROLES`. Keep `ALL_AGENT_ROLES` untouched. `isKitRole("operator")` → `true`, `isAgentRole("operator")` → `false`.
- `src/agents/identities.ts` — add the `operator` entry to `AGENT_IDENTITIES` (username `kit-operator`, `tokenVar` `KIT_TOKEN_OPERATOR` via the shared `identity()` helper, a Micah pin with a light background, `avatarFile` matching the `agents/avatars.nix` key). `IdentityRole` already covers it through `KitRole`.
- `src/identities/avatars/<name>.png` — generated by `node scripts/fetch-agent-avatars.ts` (writes every `AGENT_IDENTITIES` avatar; no script change).
- `src/runtime/session.ts` — `agencyOperatorSessionName(conversationId)` → `agency-operator-${conversationId}` and `agencyOperatorSessionPrefix()` → `"agency-operator-"`. Mirrors the steward helpers. **M1 only needs the helper; the session itself is M2.**
- `src/tools/types.ts` — declare the two new `ToolName`s **only if** the operator's own M1 list needs a name not present. M1 needs none: `session.stop` is M4 and `session.subscribe` is M3, both out of scope here. The operator's M1 list (`mr.comment`, `mr.setStatus`, `mr.openDraft`, `mr.merge`, `git.pushBranch`, `spec.splitToPlans`, `session.transcripts`, `web.search`, all `memory.*`) is already declared.
- `src/tools/acl.ts` — add the `operator` key to `ALLOWED` with exactly the M1 list above. This makes the `Record<KitRole, …>` exhaustive (TypeScript will force it the moment `KitRole` gains `operator`).
- `src/tools/create-tools.ts` — **the real work.** Every gate is `isAgentRole(role)`, so a bare `operator` entry in `ALLOWED` would mount *none* of `mr.setStatus`, `spec.splitToPlans`, `mr.merge`. Replace the three `&& isAgentRole(role)` guards with a small helper (e.g. `mountsStatusMachine(role) = isAgentRole(role) || role === OPERATOR_ROLE`) so the operator reaches the tool factory for those three, and keep every other branch (`mr.comment`, `mr.openDraft`, `git.pushBranch`, `session.transcripts`, `web.search`, `memory.*`) as-is.

**Decision — operator `setStatus`.** Reuse `createSetStatusTool`'s **description and side-effect application**, but not its state-machine gate. Add `createOperatorSetStatusTool(ctx)` in `src/tools/set-status.ts`: same `defineTool` name (`mr_set_status`), a `to` picklist of every `STATUS` value (no `allowedTargets(role)` filter, no `transitionsForRole` lookup), and a `run` that skips `canTransition`, skips the round-budget checks, and calls `ctx.applyStatusChange({ from, to, sideEffects })` with `sideEffectsFor(from, to)` — the same side-effect table, so undraft/approve/GitLab-approve still happen. Its description states plainly that the operator may set any status (the spec's authority note: the operator's authority is the token, not a state-machine edge). Wire it in `create-tools.ts` behind `role === OPERATOR_ROLE`. This is cheaper and less surprising than a `bypass` flag threaded through the existing tool, and it keeps the MR-role path untouched.

**The negatives that matter (assert in the ACL test).** The operator is not an `AgentRole`, so `roleFromLabels` never returns it. `memberRoles()` (`scripts/ensure-agent-members.ts`) filters on `isAgentRole`, so the operator gets **no** direct Maintainer on every enrolled project from that job — its rights come from M2's group-Owner grant, not from this epic. `RUNTIME_AGENT_ROLES` is unchanged. And the operator's M1 ACL deliberately omits `session.transcripts`-adjacent admin tools it is not meant to hold yet: assert the exact list so a later `session.stop` / `session.subscribe` cannot creep in before M3/M4.

**Acceptance (B).**

- [ ] `isKitRole("operator")` is `true`; `ALL_AGENT_ROLES` does not contain `operator`; `isAgentRole("operator")` is `false`; `roleFromLabels([...])` returns `operator` for no label set.
- [ ] `resolveDispatchRoles({ labels: anyStatusSet })` never includes `operator`; `resolveDispatchRoles({ labels: [], noteBody: "@kit-operator look" })` returns `["operator"]`.
- [ ] `identityForRole("operator")` has username `kit-operator`, tokenVar `KIT_TOKEN_OPERATOR`, and an avatar URL under `agency.slopkit.dev/avatars/`.
- [ ] `agencyOperatorSessionName("abc")` is `agency-operator-abc`; `agencyOperatorSessionPrefix()` is `agency-operator-`.
- [ ] `toolsAllowedForRole("operator")` equals the exact M1 list; a test asserts the exact set (not just membership) so an accidental `mr.setStatus`-style widening or a missing tool fails.
- [ ] `createToolsForRole("operator", ctx)` mounts `mr_set_status` (the operator variant), `mr_comment`, `mr_open_draft`, `mr_merge`, `git.pushBranch`, the split-to-plans tool, `session_transcripts`, `web_search`, and the memory tools — and the operator setStatus accepts a target the state machine forbids for MR roles (e.g. `status::draft → status::approved`) without throwing `InvalidTransitionError`, while still applying the side effect.
- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.

## Tests to touch

- `src/roles.test.ts` — add the operator-vs-`AgentRole` assertions (mirror the existing steward case).
- `src/agents/identities.test.ts` — its first case asserts the **exact ordered** `AGENT_IDENTITIES` array; append `"operator"` in the list and add a `kit-operator` lookup.
- `src/dispatch/resolve-roles.test.ts` — one case: a note with `@kit-operator` and no status labels returns `["operator"]`; a label-only dispatch returns a role list that never contains `operator`.
- `src/tools/acl.test.ts` — the exact-list assertion and the negative cases above.
- `src/runtime/session.test.ts` — the two new helpers.

## Sequencing and merge notes

- Tasks A and B share the `agent.name = agency-${role}` contract (`role.nix` reads `FLUE_AGENT_MODULE` at `/src/agents/${role}.ts` → `src/agents/operator.ts`), so the operator image is only *run* correctly once B's `src/agents/operator.ts` exists. Land A and B together or land B first if the branches are separate; do not publish-and-run A alone.
- `kit:ensure-identities` (`scripts/ensure-agent-identities.ts`, manual, default-branch only) creates the `kit-operator` GitLab user, avatar, group membership, and PAT once `AGENT_IDENTITIES` carries it. `accessForRole()` returns `{ group: 20 (Reporter), projects: {} }` for it — the same as a plain MR role — because M2 owns the group-Owner grant. State this in the MR notes: **the epic's acceptance that reads "a PAT CI var" is satisfied by `KIT_TOKEN_OPERATOR` existing after that job runs; the value never lands in this repo.**
- `kit:ensure-agent-members` stays a no-op for the operator (it filters `isAgentRole`), which is intentional.

## Out of scope for this epic

The rest of the spec is M2–M4 and is not planned here: the global session and entry point, the `operatorCreateEnv` helper, the group-Owner grant, subscriptions, and `session.stop` / `session.subscribe`. The operator's M1 ACL deliberately omits `session.stop` and `session.subscribe` (they arrive with M3/M4 and their `ToolName`s).

## Risks

- **Two services, one session.** Superseded: the human chose OpenCode-only, so the operator composes no `flue`. The runtime could run both (services are a `BTreeMap`; only one keeps `work`), so this was a product choice, not a runtime limit.
- **`isAgentRole` gates.** The draft plan's ACL list is *not* sufficient on its own: without the `create-tools.ts` change the operator mounts almost nothing and the bug would only show in a live session. The exact-list ACL test plus a `createToolsForRole` test are what catch it.
- **A new operator bypasses the state machine.** That is the spec's intent, but it means `mr_set_status` for the operator has no budget guard. Keep the operator variant's description explicit so a reviewer sees it as a decision.
- **Identity test churn.** `identities.test.ts` and `roles.test.ts` assert exact arrays; both need the operator added or CI fails for an unrelated-looking reason.
- **Image run before the tool surface.** Publishing the operator image before the shared tool core and its OpenCode adapters land produces a session that can chat but holds no agency tools. That is the sequencing note on the lane task; the image itself is correct.
