---
title: Operator role, identity, ACL, and operator setStatus
status: "status::draft"
kind: task
parent: operator-role
spec: operator-agent
source_mr_iid: 38
split_from_mr_iid: 38
---
Parent epic: `operator-role` (MR !38), task B. SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M1 (source MR !36).

**Outcome:** `operator` is a `KitRole` with a `kit-operator` identity, an exact M1 tool ACL that the tool factory actually mounts, and an operator `mr_set_status` that is not gated by the MR state machine. `@kit-operator` in a note dispatches it; no label set ever does. The operator agent module the lane resolves (`src/agents/operator.ts`) also lands here.

Everything below was checked against the tree at plan time. Where a call needs a short answer — the identity persona and the per-project membership this task implies — it is written in **Ask** and confirmed with the human at the bottom of this MR.

## Files

Source: `src/roles.ts`, `src/agents/identities.ts`, `src/agents/operator.ts` (new),
`src/identities/avatars/<name>.png` (generated), `src/agents/shared.ts` (one line),
`src/runtime/session.ts`, `src/tools/acl.ts`, `src/tools/create-tools.ts`,
`src/tools/set-status.ts`, `agents/avatars.nix`, `package.json`, `AGENTS.md`.
Tests: `src/roles.test.ts`, `src/agents/identities.test.ts`, `src/runtime/session.test.ts`,
`src/tools/acl.test.ts`, `src/dispatch/resolve-roles.test.ts`, `scripts/ensure-agent-members.test.ts`.

Do **not** touch: `src/gitlab/labels.ts`, `src/tools/types.ts`, `src/dispatch/`, `relay/`.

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

Add the entry by hand (the last entry, `debugger`, is not spread from `cleanFace` — mirror that):

```ts
// <display> — <look note that matches the pin below>
identity(OPERATOR_ROLE, "<Display>", "<name>.png", {
  ...cleanFace,
  hair: "...", hairProbability: 100, hairColor: "...",
  eyebrows: "...", eyes: "...", mouth: "...", nose: "...",
  shirt: "...", shirtColor: "...",
  baseColor: "f9c9b6",
  backgroundColor: "<light>",
}),
```

- The shared `identity()` helper derives `username` = `kit-operator`, `name` = `<Display> (operator)`,
  `email`, `avatar` = `https://agency.slopkit.dev/avatars/<name>.png`, and `tokenVar` = `KIT_TOKEN_OPERATOR`
  — nothing else to write there.
- **Ask: the persona.** Sticking with the cast's TV characters, the pin entries above define exactly one
  candidate: **Mycroft Holmes — the older Holmes brother, greying side-parted hair, grey collared shirt.**
  He keeps the Holmes family in the cast (no appearance collision with Sherlock's black hair and dark
  collared coat) and he is the one who runs the network and delegates rather than doing the fieldwork —
  the operator's job. If the human prefers another face, only the pin lines, the display name, the avatar
  filename, the two `agents/avatars.nix`/`AgentIdentity.avatar` strings, and the avatar test change.
- `Import` `OPERATOR_ROLE` next to `STEWARD_ROLE`.
- `IdentityRole` already covers it through `KitRole`; `identityForRole("operator")` then resolves, and
  `@kit-operator` (`parseKitMentions` → `roleFromKitUsername` → `identityForRole` → `isKitRole`) works with
  **no** code change in `src/dispatch/`.
- `src/identities/avatars/<name>.png` is produced by `node scripts/fetch-agent-avatars.ts` (it writes every
  `AGENT_IDENTITIES` entry; no script change). Commit the PNG.
- `agents/avatars.nix` — add `operator = "https://agency.slopkit.dev/avatars/<name>.png";`. `role.nix`
  reads `avatars.${role} or ""` and sets `agent.avatar`, so the Rig session header gets a face.
- `AGENTS.md` line 138 documents the identity contract; the agent table (line ~71) gains the operator row
  with the "not label-dispatched" note. One line each.

### Ask: the operator gets no project membership from this repo

`scripts/ensure-agent-members.ts` filters `isAgentRole`, so the operator gets **no** direct Maintainer on
enrolled projects from that job — intended. But `scripts/ensure-agent-identities.ts` loops over **all**
`AGENT_IDENTITIES` and its default `accessForRole` is `{ group: 40 (Maintainer), projects: {} }`. Once the
identity exists, the manual default-branch `kit:ensure-agent-identities` job therefore grants `kit-operator`
**group Maintainer on `slopkit`** — and group membership cascades to every enrolled child project, which is
real write access. That is an M2 decision in M1's clothing.

- **Default (no code change in this task):** keep `{ group: 40, projects: {} }` and say so in the MR note.
  The operator is a group Maintainer, not yet an Owner; M2 raises it to 50. It cannot publish its image or
  run until `kit-operator` exists, so this is not a privilege the epic does not already need.
- **Alternative:** an explicit `if (role === "operator") return { group: 20, projects: {} };` line in
  `accessForRole` (plus its test), mirroring the steward's carve-out, and M2 changes 20 → 50. More code, but
  the privilege step is visible in one place.
  Pick one; the test `scripts/ensure-agent-identities.test.ts` gets a case for whichever you pick.

Keep this out of `kit:ensure-agent-members`: a test in `scripts/ensure-agent-members.test.ts` asserts
`memberRoles()` does not contain `operator` (next to the existing steward/debugger case), so the negative
holds even after the identity exists.

## 3. Session helper (`src/runtime/session.ts`)

- `agencyOperatorSessionName(conversationId)` → `agency-operator-${conversationId}` and
  `agencyOperatorSessionPrefix()` → `"agency-operator-"`. Mirror the steward pair exactly.
- M1 needs the helper only; the service call and its caller are M3. Do not add a dead-except-tests export
  anywhere else. Note the collision the M3 planner must handle: the relay's generic path would build
  `agency-<projectId>-<iid>-operator` and `flueConversationId` would build `kit-mr-<id>-operator`. Neither
  may ever be reached for this role (the operator is not an `AgentRole` and not label-dispatched), and the
  operator session name is conversation-scoped, not MR-scoped. Leave a one-line comment saying so beside
  the helper; do not build a dispatch guard for a path that cannot run.

## 4. Tools

- `src/tools/acl.ts` — add the `operator` key with exactly the M1 list, in the house order used by the
  other roles:
  `mr.comment`, `mr.setStatus`, `mr.openDraft`, `mr.merge`, `git.pushBranch`, `spec.splitToPlans`,
  `session.transcripts`, `web.search`, `...MEMORY_TOOLS`.
  This completes the now-exhaustive `Record<KitRole, …>` (the typecheck forces it once `KitRole` gains
  `operator`, which is the point). **No `STEWARD_ALLOWED`-style export** for the operator: the steward
  export exists because the steward tool factory consumes it, and the operator factory reads `role` normally.
- `src/tools/create-tools.ts` — **the real work.** Three gates end in `&& isAgentRole(role)`
  (`mr.setStatus`, `spec.splitToPlans`, `mr.merge`); a bare ACL entry would mount *none* of them and the
  operator would silently lose status, split, and merge. Introduce
  `function mountsRoleTools(role: KitRole): boolean { return isAgentRole(role) || role === OPERATOR_ROLE; }`
  (name it for what it means, not for the state machine it happens to gate today) and use it in those three
  conditions. Every other branch (`mr.comment`, `mr.openDraft`, `git.pushBranch`, `session.transcripts`,
  `web.search`, `memory.*`) already gates on the ACL alone and stays byte-identical.
  Replace the raw `createSetStatusTool(role as AgentRole, bound)` with a branch:
  `role === OPERATOR_ROLE ? createOperatorSetStatusTool(bound) : createSetStatusTool(role as AgentRole, bound)`.
  Re-export `createStewardTools` as today.
- `package.json` `exports` gains `"./agents/operator": "./src/agents/operator.ts"` and the agent module:

```ts
"use agent";
import { useTool } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import { agentInstructions, mountAgentBase, toolContextFromEnv } from "@slopkit/agency/runtime";
import { createOperatorTools } from "@slopkit/agency/tools";

export function Operator(options?: { model?: string }) {
  const base = mountAgentBase("operator", options);
  const ctx = toolContextFromEnv("operator", { projectId: base.projectId, mrIid: base.mrIid });
  for (const tool of createOperatorTools(ctx)) useTool(tool);
  return agentInstructions(
    "You are <Display> (operator). …operate any project the token can see; say which project you act on; your authority is the token, not the MR state machine…",
    { round: base.round, notes: base.notes, role: "operator" },
  );
}
Operator.agentName = "operator";
Operator.identity = identityForRole("operator")!;
```

  - `createOperatorTools(ctx)` is a two-line addition to `src/tools/create-tools.ts` next to
    `createStewardTools`: `return createToolsForRole(OPERATOR_ROLE, ctx);`. It exists so the module and the
    tests share one entry point, not to add behavior.
  - The operator session is not MR-scoped, so `mrIid` will be 0 and the MR tools dry-run/log — correct for
    M1 (the session can be prompted about a project; MR mutations start mattering in M2/M3). Do not add an
    initial-data schema here: that is M2, and `sources`/`triggerContext` arrive with the entry point.
  - **Blurb scope:** two or three sentences stating what the operator may do and how it behaves. The
    subscription loop, the stop-and-retry story, and `operatorCreateEnv` are **M2/M3/M4** — do not write
    them here or the description will promise tools the ACL does not hold yet.
- `src/agents/shared.ts` — one line, and only one: `sharedInstructionsForRole(role)` currently special-cases
  the steward's `glab` rule. Leave the operator on the default rule. It must still obey "talk to the human
  with `mr_comment`", but it must also not be told MR-round-budget rules that do not bind it. Minimal edit:

```ts
  if (role === OPERATOR_ROLE) {
    return SHARED_INSTRUCTIONS.replace(STATUS_MACHINE_RULE, OPERATOR_AUTHORITY_RULE);
  }
```

  with `OPERATOR_AUTHORITY_RULE` =
  ``"- You are not on the MR status state machine: `mr_set_status` accepts any status:: value and skips the round budget. Say in a note when you set a status on another agent's MR."``
  (define `STATUS_MACHINE_RULE` as the existing "Status changes are a state machine…" line, hoisted to a
  constant so both replacements share it). If the developer judges one string constant too invasive, the
  equivalent is to put the same sentence in the operator blurb — but then it is not shared by `agentInstructions`
  in tests. Prefer the constant.

## 5. Operator `mr_set_status` — decision taken here

Reuse `createSetStatusTool`'s **side-effect application**, not its state-machine gate. Add
`createOperatorSetStatusTool(ctx: ToolContext)` in `src/tools/set-status.ts`:

- same `defineTool` name (`mr_set_status`) and same `durable: true`;
- `to` picklist over every `STATUS` value (`v.picklist(Object.values(STATUS))`) — no `allowedTargets(role)`
  filter, no `transitionsForRole` lookup;
- a description that says plainly the operator may set any status: its authority is the token, not a
  state-machine edge;
- `run` = read labels, `parseMrStatus` for `from`, then `sideEffectsFor(from, to)` and
  `ctx.applyStatusChange({ from, to, sideEffects })`, wrapped in the same `step.do("labels")` /
  `step.do("status")` shape as the existing tool. **No `canTransition`, no round-budget block.**

Two behaviors the developer should write down rather than discover later:

- **`from` is mandatory.** `applyStatusChange` does a read-modify-write on the fetched MR's labels and
  undraft/approve on side effects, so it needs the MR to have a recognizable `status::*` label. `to === from`
  (e.g. `status::draft → status::draft`: re-adding the same label, `sideEffectsFor` is `[]`, side effects are
  no-ops) is allowed — the operator variant does not reject a no-op transition, the MR-role one rejects it
  only because no edge exists. Keep the "no recognizable status::* label" error the MR-role tool throws; do
  not invent a resolution for a label-less MR in this task. This is how the operator un-blocks a stuck MR
  (set `status::in-progress`) that a human abandons — say so in the description so the tool's purpose reads
  clearly.
- **Abuse surface, accepted.** Setting `status::blocked` this way triggers `post_block_summary`, which no
  longer stops anything, since the operator is exempt from the budget. That is the spec's stated trade; the
  operator is instructed to note what it did. Record the trade in the MR note.

Wire it in `create-tools.ts` behind `role === OPERATOR_ROLE` as described in §4. Do not thread a `bypass`
flag through `createSetStatusTool`; the MR-role path stays untouched this way.

## 6. Negatives to assert

- `isKitRole("operator")` true; `ALL_AGENT_ROLES` lacks it; `isAgentRole("operator")` false;
  `ALL_KIT_ROLES` contains it; `roleFromLabels([...])` yields it for no label set.
- `roleFromKitUsername("kit-operator")` → `"operator"`, and `roleFromKitUsername("kit-debugger")` stays
  `null`: `debugger` is an `IdentityRole` only, so the `isKitRole` guard in `roleFromKitUsername` keeps
  rejecting it. (That guard is also the only reason adding an identity entry is not itself a dispatch grant —
  assert it, so the two facts stay coupled.)
- `memberRoles()` (`scripts/ensure-agent-members.ts`) does not contain `operator`.
- `RUNTIME_AGENT_ROLES` is unchanged and does not contain `operator`.
- The M1 ACL deliberately omits `session.stop` / `session.subscribe` (M3/M4) and
  `mr.merge`-adjacent write tools it should not have (`session.transcripts` **is** in). Assert the exact list
  as a set so neither M3/M4 name can creep in early and nothing can silently drop out.

## 7. Tests

- `src/roles.test.ts` — operator-vs-`AgentRole` assertions, mirroring the steward case.
- `src/agents/identities.test.ts` — append `"operator"` to the exact ordered array (before `"debugger"`,
  matching `AGENT_IDENTITIES` order) and add a `kit-operator` lookup (`username`, `tokenVar`,
  `avatarPath.endsWith("/<name>.png")`).
- `src/dispatch/resolve-roles.test.ts` — `resolveDispatchRoles({ labels: [], noteBody: "@kit-operator look" })`
  → `["operator"]`; a loop over every label set already exercised in the file returns a list that never
  contains `operator`.
- `src/runtime/session.test.ts` — the two new helpers.
- `src/tools/acl.test.ts`
  - exact-set assertion for `toolsAllowedForRole("operator")`;
  - deny-list: `session.stop` / `session.subscribe` are not in `ToolName` and not allowed;
  - `createToolsForRole("operator", mockCtx({ role: "operator" }))` mounts `mr_set_status`, `mr_comment`,
    `mr_open_draft`, `mr_merge`, `git_push_branch`, `spec_split_to_plans`, `session_transcripts`, `web_search`,
    and the four memory tools;
  - the operator `mr_set_status` accepts `to: STATUS.approved` with `from: STATUS.draft` **without**
    throwing `InvalidTransitionError`, and calls `applyStatusChange` once. Use a `(from, to)` pair that is
    also a real edge so the side-effect assertion means something: `from: STATUS.inProgress,
    to: STATUS.readyForReview` → `sideEffects: ["undraft"]`, plus the separate `draft → approved` case for
    the no-gate claim.
- `scripts/ensure-agent-members.test.ts` — the `operator` negative (and the `accessForRole` case if you take
  the alternative in the Ask).

## Acceptance

- [ ] `isKitRole("operator")` true; `ALL_AGENT_ROLES` lacks it; `isAgentRole("operator")` false; `ALL_KIT_ROLES`
      contains it; `roleFromLabels(anyLabelSet)` never yields `operator`.
- [ ] `resolveDispatchRoles({ labels: anyStatusSet })` never includes `operator`;
      `resolveDispatchRoles({ labels: [], noteBody: "@kit-operator look" })` returns `["operator"]`.
- [ ] `identityForRole("operator")` has username `kit-operator`, tokenVar `KIT_TOKEN_OPERATOR`, and an avatar
      URL under `agency.slopkit.dev/avatars/`; `agents/avatars.nix` carries the same URL; the PNG exists at
      `src/identities/avatars/<name>.png` and is committed.
- [ ] `agencyOperatorSessionName("abc")` is `agency-operator-abc`; `agencyOperatorSessionPrefix()` is
      `agency-operator-`.
- [ ] `toolsAllowedForRole("operator")` equals the exact M1 list (asserted as a set, not membership).
- [ ] `createToolsForRole("operator", ctx)` mounts `mr_set_status` (the operator variant), `mr_comment`,
      `mr_open_draft`, `mr_merge`, `git_push_branch`, `spec_split_to_plans`, `session_transcripts`,
      `web_search`, and the memory tools; the operator `mr_set_status` accepts `status::draft →
      status::approved` without `InvalidTransitionError` and still applies `sideEffectsFor`.
- [ ] `memberRoles()` still excludes `operator`; `RUNTIME_AGENT_ROLES` unchanged.
- [ ] `AGENTS.md` names the operator and says it is not label-dispatched.
- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.

## Verification for the developer

1. `npm ci` (if node_modules is stale) → `npm run check:types` → `npm run lint` → `npm test`.
2. `node --experimental-strip-types -e '…'` scratch check that `resolveDispatchRoles` returns `["operator"]`
   for the mention and `[]`/never-operator for label sets — or just read the new test output.
3. `node scripts/fetch-agent-avatars.ts` and confirm the new PNG is written (it rewrites every avatar; only
   the new file should appear in `git status` — if the others churn, `git checkout` them).
4. `git diff --stat` should show no change to `src/gitlab/labels.ts`, `src/tools/types.ts`, `src/dispatch/`,
   `relay/`, `scripts/ensure-agent-members.ts`.

## Sequencing note

Sibling task A (`operator-agent-lane-and-image`) points `FLUE_AGENT_MODULE` at
`/lib/node_modules/@slopkit/agency/src/agents/operator.ts`; this task creates that file. Land both on the same
branch, or land this first. Do not publish and run the operator image before `src/agents/operator.ts` exists.

Merging this task MR is what makes `operator` a real role in the published package: `publish-agents` pushes
`agency-operator:latest` from the sibling task, and nothing runs it until the merge. The identity job stays
manual and default-branch only, so the `kit-operator` user and `KIT_TOKEN_OPERATOR` appear only after a human
runs `kit:ensure-agent-identities` post-merge — say that in the MR note so nobody waits on it.

## Out of scope (do not build here)

`operatorCreateEnv` / the operator entry point / the group-Owner grant / the scratch-clone workdir (M2);
subscriptions and pipeline events (M3); `session.stop`, and moving `session_transcripts` off steward-only
(M4 — it is already ACL-gated, so the operator merely *has* it after this task); the OpenCode layer compose
and the image (task A).
