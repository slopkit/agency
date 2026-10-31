---
title: Operator role, identity, ACL, and operator setStatus
status: "status::ready"
kind: task
parent: operator-role
spec: operator-agent
source_mr_iid: 38
split_from_mr_iid: 38
mr_iid: 43
---
Parent epic: `operator-role` (MR !38), task B. SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M1 (source MR !36).

**Outcome:** `operator` is a `KitRole` with a `kit-operator` identity (`KIT_TOKEN_OPERATOR`), the `agency-operator-` session-name helpers, an operator `mr_set_status` that is not gated by the MR state machine, and the exact M1 ACL row. `@kit-operator` in a note dispatches it; no label set ever does.

**Changed after task A (!42) merged — read this before the rest.** Task A landed the operator lane with **OpenCode as the work service and no Flue layer at all** (human decision on !42, 2026-10-12): `agents/agency-operator/default.nix` composes `unslop gitlab opencode devenv operator-kit`, and there is **no** `flue` service and **no** `FLUE_AGENT_MODULE`. Consequences this plan now reflects:

- **There is no `src/agents/operator.ts` and there will not be one.** The order of the two tasks in the split note ("land !43 first so the lane can resolve its module") is obsolete: the lane does not resolve a Flue module. Delete that sequencing claim from your mental model.
- **The operator is not a Flue agent, so it never reaches `mountAgentRuntime`/`createToolsForRole`.** `mountAgentRuntime` takes `AgentRole`; the operator is not one. Its tools reach OpenCode through `@opencode-ai/plugin` adapters declared as layer `tools.<name>.source`, which is the sibling task `operator-tools-shared-core` (handed to the scaffolder on !42, **not yet opened** — no branch or MR exists as of this run).
- **So the ACL row this task writes has no runtime consumer yet.** It is the authoritative statement of what the operator may do, and the sibling task scopes the OpenCode adapters to exactly this list. Write it as the contract; do not build a Flue mounting path for the operator to "make it live". That path cannot exist without a Flue agent.
- **`create-tools.ts` still needs the operator untouched-safe fix**, but for a different reason than the draft plan gave: not "so the operator mounts three tools", but "so no future Flue-composed role or a mistaken `mountAgentRuntime("operator")` silently drops tools, and so the ACL row is not a lie." See §4.

**Decisions locked with the human (2026-10-13):** the persona is **Mycroft**, name only (no
surname); the operator keeps the default group membership path (see "Group membership", no
`accessForRole` change); and the operator's gate-skipping `mr_set_status` requirement is tracked in
**this** plan and handed to the sibling task in the MR note (see §4c).

**Files.** Source: `src/roles.ts`, `src/agents/identities.ts`,
`src/identities/avatars/mycroft.png` (generated), `src/runtime/session.ts`,
`src/tools/acl.ts`, `src/tools/create-tools.ts`, `src/tools/set-status.ts`,
`agents/avatars.nix`, `AGENTS.md`. Tests: `src/roles.test.ts`,
`src/agents/identities.test.ts`, `src/runtime/session.test.ts`, `src/tools/acl.test.ts`,
`src/dispatch/resolve-roles.test.ts`, `scripts/ensure-agent-members.test.ts`.

Do **not** touch: `src/gitlab/labels.ts`, `src/tools/types.ts`, `src/dispatch/`, `relay/`,
`src/agents/shared.ts`, `package.json`, `layers/**`, `agents/agency-operator*`.

## 1. Role (`src/roles.ts`)

- Add `OPERATOR_ROLE = "operator" as const`, `type OperatorRole`, extend to
  `KitRole = AgentRole | StewardRole | OperatorRole`, append `OPERATOR_ROLE` to `ALL_KIT_ROLES`.
- Leave `ALL_AGENT_ROLES` untouched. `isKitRole("operator")` → true, `isAgentRole("operator")` → false.
- `src/gitlab/labels.ts` — **no change**. `roleFromLabels` returns `AgentRole | null`, so it can never name
  the operator; the `resolveDispatchRoles` exclusion is structural, not a runtime check.
- `src/tools/types.ts` — **no change**. Every M1 name already exists in `ToolName`. `session.stop` (M4) and
  `session.subscribe` (M3) are out of scope and must not be declared here: the `Record<KitRole, …>` in the
  ACL stays exhaustive without them, so a missing name fails the typecheck instead of creeping in.
- Grep check before pushing: `isAgentRole` has exactly four non-test call sites —
  `create-tools.ts` (three guards, §4) and `scripts/ensure-agent-members.ts` (intentionally unchanged).
  Nothing else branches on it, so the operator cannot leak into an MR path.

## 2. Identity (`src/agents/identities.ts`)

Add the entry by hand (the last entry, `debugger`, is not spread from `cleanFace` — mirror that).
**The persona is decided: Mycroft, name only** (human, 2026-10-13). The display name is `"Mycroft"`,
so `name` becomes `Mycroft (operator)` and the avatar file is `mycroft.png`:

```ts
// Mycroft Holmes — the older Holmes brother: greying side-parted hair, grey collared shirt.
// Runs the network and delegates; no collision with Sherlock's black hair and dark collared coat.
identity(OPERATOR_ROLE, "Mycroft", "mycroft.png", {
  ...cleanFace,
  hair: "fonze",          // side-parted, matches the greying steward/house pin family
  hairProbability: 100,
  hairColor: "8b7d6b",    // grey-brown, distinct from Alfred's 4a312c
  eyebrows: "up",
  eyes: "eyes",
  mouth: "smirk",
  nose: "pointed",
  shirt: "collared",
  shirtColor: "6b7280",   // grey, distinct from Sherlock's 2c3e50
  baseColor: "f9c9b6",
  backgroundColor: "eef2f5",
}),
```

- The shared `identity()` helper derives `username` = `kit-operator`, `name` = `Mycroft (operator)`,
  `email`, `avatar` = `https://agency.slopkit.dev/avatars/mycroft.png`, and `tokenVar` =
  `KIT_TOKEN_OPERATOR` — nothing else to write there.
- The pin values above are a starting point, not a contract: vary them if the rendered Mycroft
  collides with Alfred or House, but keep the greying side-part and grey collared shirt so the
  silhouette stays readable, and keep the exact traits pinned (no seed).
- Import `OPERATOR_ROLE` next to `STEWARD_ROLE`.
- `IdentityRole` already covers it through `KitRole`; `identityForRole("operator")` then resolves, and
  `@kit-operator` (`parseKitMentions` → `roleFromKitUsername` → `identityForRole` → `isKitRole`) works with
  **no** code change in `src/dispatch/`. Verified: `roleFromKitUsername("kit-debugger")` stays `null` because
  `debugger` is not a `KitRole`, so the same guard keeps the operator honest.
- `src/identities/avatars/mycroft.png` is produced by `node scripts/fetch-agent-avatars.ts` (it writes every
  `AGENT_IDENTITIES` entry; no script change). Commit the PNG.
- `agents/avatars.nix` — add `operator = "https://agency.slopkit.dev/avatars/mycroft.png";`. This file
  is the only reason the operator's image has a face at all; it is this task's, not task A's (task A
  already merged and left it out on purpose — see its review).
- `AGENTS.md` — add the operator row to the agent table with the "not label-dispatched" note, and one line
  in the facts section: OpenCode is the operator's work service, no Flue, tools via the shared core.

## 3. Session helper (`src/runtime/session.ts`)

- `agencyOperatorSessionName(conversationId)` → `agency-operator-${conversationId}` and
  `agencyOperatorSessionPrefix()` → `"agency-operator-"`. Mirror the steward pair exactly.
- M1 needs the helper only; the session itself is M2. Leave a one-line comment recording that the relay's
  generic path would build `agency-<projectId>-<iid>-operator` and `flueConversationId` would build
  `kit-mr-<id>-operator` — neither can be reached (the operator is not an `AgentRole` and is never
  label-dispatched), and the operator session is conversation-scoped, not MR-scoped. Do not build a dispatch
  guard for a path that cannot run.

## 4. Tools — what this task can and cannot deliver

### 4a. `src/tools/acl.ts` (the deliverable)

Add the `operator` key with exactly the M1 list, in the house order:

```
mr.comment, mr.setStatus, mr.openDraft, mr.merge, git.pushBranch,
spec.splitToPlans, session.transcripts, web.search, ...MEMORY_TOOLS
```

This completes the now-exhaustive `Record<KitRole, …>` (the typecheck forces it once `KitRole` gains
`operator`, which is the point). **Say in a comment that the operator is not a Flue role and this row is
consumed by the OpenCode tool adapters (sibling task), not by `createToolsForRole` at runtime** — otherwise
the next reader assumes an unused row is dead code and deletes it.

No `STEWARD_ALLOWED`-style export for the operator: the steward export exists because the steward factory
consumes it; the operator has no Flue factory.

### 4b. `src/tools/create-tools.ts` (keep it honest, do not widen the Flue path)

Three gates end in `&& isAgentRole(role)` (`mr.setStatus`, `spec.splitToPlans`, `mr.merge`). Because the
operator never reaches this function, those guards are not a live bug today. Fix them anyway, small and
behavior-preserving for the eight MR roles:

- Rename the intent, not just the predicate. Introduce
  `function mountsFlueTools(role: KitRole): boolean { return isAgentRole(role); }` is pointless — so instead
  leave the three conditions as `isAgentRole(role)` and add **one** comment above them:

  ```
  // Flue-composed roles only: the operator is an OpenCode role (see roles.ts) and
  // gets its tools from layers/agency's `tools.<name>.source` adapters, not here.
  // Keep this gate on isAgentRole so a mistaken mountAgentRuntime("operator") fails
  // loudly instead of mounting a state-machine tool the operator must not have.
  ```

- Do **not** add `createOperatorTools` / an operator branch to this file, and do **not** add
  `createOperatorSetStatusTool` wiring here. There is nothing to wire it into. The human chose the
  comment over a `mountsStatusMachine(role) = isAgentRole(role) || role === OPERATOR_ROLE` helper
  (2026-10-13): the extra branch would be dead and would imply a live path the operator does not have.

### 4c. `src/tools/set-status.ts` — **deferred to the sibling task; do not write it here**

The draft plan put `createOperatorSetStatusTool` here. That tool has no consumer in this repo: the operator is
not a Flue role, and the OpenCode adapters live in `src/tools/opencode/` and are written by
`operator-tools-shared-core`. Writing a Flue `defineTool` the operator cannot mount would be dead code and
would make the ACL test pass against a tool no session ever calls.

What matters here instead: the ACL row says the operator holds `mr.setStatus`, and the sibling task's
`mr_set_status` adapter must skip the state-machine gate and use `sideEffectsFor(from, to)`. **The
human's call (2026-10-13) is that this requirement is tracked here and mentioned in the MR note**, so
it survives while the sibling task is unopened. Concrete requirement to carry:

> `mr_set_status` for the operator: same tool name, a `to` picklist over every `STATUS` value, no
> `canTransition` check, no round-budget check, and `ctx.applyStatusChange({ from, to, sideEffects:
> sideEffectsFor(from, to) })`. `from` still comes from a recognizable `status::*` label (the apply is
> a read-modify-write). The description states the operator may set any status: its authority is the
> token, not a state-machine edge.

Do not write the implementation here. Its honest home is a Flue-free core function under
`src/tools/core/` (the sibling task's directory) plus the OpenCode adapter in `src/tools/opencode/`.

### 4d. The identity → tool wiring gap (say it out loud in the MR note)

After this task, `kit-operator` exists, the ACL row exists, and `@kit-operator` dispatches — but the operator
session still has **no agency tools** until `operator-tools-shared-core` lands, because the OpenCode adapters
and their `layers/agency` `tools.<name>.source` entries are that task's. That is consistent with task A's own
"chats but holds no agency tools until the sibling task lands" note. Do not imply otherwise in the description.

## 5. Negatives to assert

- `isKitRole("operator")` true; `ALL_AGENT_ROLES` lacks it; `isAgentRole("operator")` false;
  `ALL_KIT_ROLES` contains it; `roleFromLabels(anyLabelSet)` never yields it.
- `roleFromKitUsername("kit-operator")` → `"operator"`; `roleFromKitUsername("kit-debugger")` stays `null`
  (the `isKitRole` guard is the only thing that keeps an identity entry from becoming a dispatch grant —
  assert it so the two stay coupled).
- `memberRoles()` (`scripts/ensure-agent-members.ts`) does not contain `operator`.
- `RUNTIME_AGENT_ROLES` is unchanged and does not contain `operator`.
- The M1 ACL deliberately omits `session.stop` / `session.subscribe` (M3/M4). Assert the exact list as a
  **set** so neither can creep in early and nothing can silently drop out.

## 6. Tests

- `src/roles.test.ts` — operator-vs-`AgentRole` assertions, mirroring the steward case.
- `src/agents/identities.test.ts` — append `"operator"` to the exact ordered array (before `"debugger"`,
  matching `AGENT_IDENTITIES` order) and add a `kit-operator` lookup (`username`, `tokenVar`,
  `avatarPath.endsWith("/mycroft.png")`).
- `src/dispatch/resolve-roles.test.ts` — `resolveDispatchRoles({ labels: [], noteBody: "@kit-operator look" })`
  → `["operator"]`; a loop over the label sets already exercised in the file returns lists that never contain
  `operator`.
- `src/runtime/session.test.ts` — the two new helpers.
- `src/tools/acl.test.ts` — exact-set assertion for `toolsAllowedForRole("operator")`; deny-list for
  `session.stop` / `session.subscribe`; and a comment-backed test that `createToolsForRole("operator", ctx)`
  returns **no** `mr_set_status` (it must not mount a state-machine tool for the operator) while still
  mounting `mr_comment`, `mr_open_draft`, `git_push_branch` and the memory tools if it is ever called — that
  is the one behavior `create-tools.ts` actually decides for the operator today.
- `scripts/ensure-agent-members.test.ts` — the `operator` negative. No `accessForRole` change is made
  (see "Group membership").

## Acceptance

- [ ] `isKitRole("operator")` true; `ALL_AGENT_ROLES` lacks it; `isAgentRole("operator")` false; `ALL_KIT_ROLES`
      contains it; `roleFromLabels(anyLabelSet)` never yields `operator`.
- [ ] `resolveDispatchRoles({ labels: anyStatusSet })` never includes `operator`;
      `resolveDispatchRoles({ labels: [], noteBody: "@kit-operator look" })` returns `["operator"]`.
- [ ] `identityForRole("operator")` has username `kit-operator`, tokenVar `KIT_TOKEN_OPERATOR`, and an avatar
      URL under `agency.slopkit.dev/avatars/`; `agents/avatars.nix` carries the same URL; the PNG exists at
      `src/identities/avatars/mycroft.png` and is committed.
- [ ] The operator identity is named `Mycroft` (`identityForRole("operator")?.name === "Mycroft (operator)"`).
- [ ] `agencyOperatorSessionName("abc")` is `agency-operator-abc`; `agencyOperatorSessionPrefix()` is
      `agency-operator-`.
- [ ] `toolsAllowedForRole("operator")` equals the exact M1 list (asserted as a set, not membership).
- [ ] `memberRoles()` still excludes `operator`; `RUNTIME_AGENT_ROLES` unchanged.
- [ ] No new `src/agents/operator.ts`, no `operator` entry in `package.json` exports, no `src/agents/shared.ts`
      change, no `layers/**` change — the operator is an OpenCode role.
- [ ] `AGENTS.md` names the operator, says it is not label-dispatched, and names OpenCode as its runtime.
- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.

## Verification for the developer

1. `npm run check:types` → `npm run lint` → `npm test`.
2. `node scripts/fetch-agent-avatars.ts` and confirm only the new PNG appears in `git status` (the script
   rewrites every avatar; if the others churn, `git checkout` them).
3. `git diff --stat` should show no change to `src/gitlab/labels.ts`, `src/tools/types.ts`,
   `src/tools/set-status.ts`, `src/dispatch/`, `relay/`, `src/agents/shared.ts`, `package.json`,
   `layers/`, `agents/agency-operator*`.
4. Sanity-check the claim the plan now rests on: `grep -rn "createToolsForRole\|mountAgentRuntime" src
   agents relay` shows the operator is never passed to either.

## Sequencing note

Task A (!42) is merged. This task has **no** dependency on a Flue operator module (there is none) and does not
unblock task A (which already publishes `agency-operator:latest`). The remaining dependency is the other
direction: the operator session holds no agency tools until `operator-tools-shared-core` lands its OpenCode
adapters and the `layers/agency` `tools.<name>.source` entries. That task was handed to the scaffolder on !42
and **has no MR yet** — mention it in the MR note so a human re-raises it rather than waiting. The
operator's gate-skipping `mr_set_status` requirement is tracked in this plan (§4c) and repeated in
the MR note, per the human's 2026-10-13 call.

`kit:ensure-identities` (manual, default-branch only) creates the `kit-operator` user, avatar, group
membership, and PAT once `AGENT_IDENTITIES` carries it. The epic's "a PAT CI var" acceptance is satisfied by
`KIT_TOKEN_OPERATOR` existing after that job runs; the value never lands in this repo.

## Group membership this task implies (decided: keep the default)

`ensure-agent-members` filters `isAgentRole`, so the operator gets no direct Maintainer on enrolled
projects — intended, and asserted.

`ensure-agent-identities` loops over **all** `AGENT_IDENTITIES` and defaults to
`{ group: 40 (Maintainer), projects: {} }`. So the manual default-branch `kit:ensure-agent-identities`
job makes `kit-operator` a **group Maintainer on `slopkit`**, and group membership cascades to every
enrolled child project. **The human chose (a) on 2026-10-13: keep the default, change nothing in
`accessForRole`.** M2 raises it to 50 (Owner). The operator cannot use a tool until the sibling task
and M2 land, so this is not a capability the epic does not already need.

Say this out loud in the MR note: `kit:ensure-identities` will grant the operator group Maintainer,
and M2 owns the Owner grant. Do **not** add an `if (role === "operator")` carve-out.

## Out of scope (do not build here)

The OpenCode tool adapters, `src/tools/core/`, `src/tools/step.ts`, and the `layers/agency`
`tools.<name>.source` entries — that is `operator-tools-shared-core`, a sibling task (unopened). The operator
`mr_set_status` implementation — no Flue consumer exists; the gate-skipping behavior is a requirement this
plan hands to that sibling task. `operatorCreateEnv`, the entry point, the group-Owner grant, the
scratch-clone workdir (M2); subscriptions and pipeline events (M3); `session.stop` (M4). The lane, the image,
and the compose (task A, merged).
