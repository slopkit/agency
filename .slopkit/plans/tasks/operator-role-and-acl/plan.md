---
title: Operator role, identity, ACL, and operator setStatus
status: "status::draft"
kind: task
parent: operator-role
spec: operator-agent
source_mr_iid: 38
split_from_mr_iid: 38
---
Parent epic: `operator-role` (MR !38). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M1 (source MR !36).

**Outcome:** `operator` is a `KitRole` with a `kit-operator` identity, an exact M1 tool ACL that the tool factory actually mounts, and an operator `mr_set_status` that is not gated by the MR state machine. `@kit-operator` in a note dispatches it; no label set ever does.

**Files:** `src/roles.ts`, `src/agents/identities.ts`, `src/identities/avatars/<name>.png` (generated), `src/runtime/session.ts`, `src/tools/acl.ts`,
`src/tools/create-tools.ts`, `src/tools/set-status.ts`, plus tests. **Also** the operator agent module the lane resolves (see Sequencing).

## 1. Role (`src/roles.ts`)

- Add `OPERATOR_ROLE = "operator" as const`, `type OperatorRole`, extend `KitRole = AgentRole | StewardRole | OperatorRole`, add `OPERATOR_ROLE` to `ALL_KIT_ROLES`.
- Leave `ALL_AGENT_ROLES` untouched. `isKitRole("operator")` → true, `isAgentRole("operator")` → false.
- `src/gitlab/labels.ts` — no change. `roleFromLabels` returns `AgentRole | null`, so it can never name the operator; `resolveDispatchRoles` exclusion is structural, not a runtime check.

## 2. Identity (`src/agents/identities.ts`)

- Add the `operator` entry to `AGENT_IDENTITIES`: username `kit-operator`, `tokenVar` `KIT_TOKEN_OPERATOR` via the shared `identity()` helper, a Micah pin with a light background, `avatarFile` matching the `agents/avatars.nix` key.
- `src/identities/avatars/<name>.png` is produced by `node scripts/fetch-agent-avatars.ts`; no script change.
- `IdentityRole` already covers it through `KitRole`.
- Documenter/note surfaces are unchanged; `@kit-operator` resolution (`parseKitMentions` → `roleFromKitUsername` → `identityForRole` → `isKitRole`) then works with **no** code change in `src/dispatch/`.

## 3. Session helper (`src/runtime/session.ts`)

- `agencyOperatorSessionName(conversationId)` → `agency-operator-${conversationId}` and `agencyOperatorSessionPrefix()` → `"agency-operator-"`. Mirrors the steward helpers. M1 only needs the helper; the session itself is M2.

## 4. Tools

- `src/tools/acl.ts` — add the `operator` key with exactly the M1 list: `mr.comment`, `mr.setStatus`, `mr.openDraft`, `mr.merge`, `git.pushBranch`, `spec.splitToPlans`, `session.transcripts`, `web.search`, all `memory.*`. This completes the now-exhaustive `Record<KitRole, …>`.
- `src/tools/create-tools.ts` — **the real work.** Every gate is `isAgentRole(role)`, so a bare ACL entry would mount *none* of `mr.setStatus`, `spec.splitToPlans`, `mr.merge`. Replace the three `&& isAgentRole(role)` guards with a small helper (e.g. `mountsStatusMachine(role) = isAgentRole(role) || role === OPERATOR_ROLE`) and leave every other branch (`mr.comment`, `mr.openDraft`, `git.pushBranch`, `session.transcripts`, `web.search`, `memory.*`) as is.
- `src/tools/types.ts` — declare new `ToolName`s **only if** a name is missing. M1 needs none: `session.stop` is M4 and `session.subscribe` is M3, both out of scope.

## 5. Operator `mr_set_status` — decision taken here

Reuse `createSetStatusTool`'s **description and side-effect application**, not its state-machine gate. Add `createOperatorSetStatusTool(ctx)` in `src/tools/set-status.ts`: same `defineTool` name (`mr_set_status`), a `to` picklist of every `STATUS` value (no `allowedTargets(role)` filter, no `transitionsForRole` lookup), and a `run` that skips `canTransition` and the round-budget checks and calls `ctx.applyStatusChange({ from, to, sideEffects })` with `sideEffectsFor(from, to)` — the same side-effect table, so undraft/approve/GitLab-approve still happen. Its description states plainly that the operator may set any status: its authority is the token, not a state-machine edge. Wire it in `create-tools.ts` behind `role === OPERATOR_ROLE`.

## Negatives to assert

- The operator is not an `AgentRole`, so `roleFromLabels` never returns it and no label set dispatches it.
- `memberRoles()` (`scripts/ensure-agent-members.ts`) filters `isAgentRole`, so the operator gets **no** direct Maintainer from that job. Its rights come from M2's group-Owner grant, not this epic.
- `RUNTIME_AGENT_ROLES` is unchanged.
- The M1 ACL deliberately omits `session.stop` / `session.subscribe` (M3/M4). Assert the exact list so neither can creep in early.

## Tests

- `src/roles.test.ts` — operator-vs-`AgentRole` assertions (mirror the steward case).
- `src/agents/identities.test.ts` — append `"operator"` to the exact ordered array and add a `kit-operator` lookup.
- `src/dispatch/resolve-roles.test.ts` — `@kit-operator` with no status labels returns `["operator"]`; any label set returns a list that never contains `operator`.
- `src/tools/acl.test.ts` — exact-list assertion plus the negatives above.
- `src/runtime/session.test.ts` — the two new helpers.

## Acceptance

- [ ] `isKitRole("operator")` true; `ALL_AGENT_ROLES` lacks it; `isAgentRole("operator")` false; `roleFromLabels` never yields it.
- [ ] `resolveDispatchRoles({ labels: anyStatusSet })` never includes `operator`; `resolveDispatchRoles({ labels: [], noteBody: "@kit-operator look" })` returns `["operator"]`.
- [ ] `identityForRole("operator")` has username `kit-operator`, tokenVar `KIT_TOKEN_OPERATOR`, and an avatar URL under `agency.slopkit.dev/avatars/`.
- [ ] `agencyOperatorSessionName("abc")` is `agency-operator-abc`; `agencyOperatorSessionPrefix()` is `agency-operator-`.
- [ ] `toolsAllowedForRole("operator")` equals the exact M1 list (asserted as a set, not membership).
- [ ] `createToolsForRole("operator", ctx)` mounts `mr_set_status` (the operator variant), `mr_comment`, `mr_open_draft`, `mr_merge`, `git.pushBranch`, the split-to-plans tool, `session_transcripts`, `web_search`, and the memory tools — and the operator `mr_set_status` accepts a target the state machine forbids for MR roles (e.g. `status::draft → status::approved`) without throwing `InvalidTransitionError`, while still applying the side effect.
- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.

## Sequencing note

The operator lane resolves its Flue module from `src/agents/${role}.ts`, so this task also provides the operator agent module the lane points at. Land it on the same branch as `operator-agent-lane-and-image`, or land it first — do not publish and run the image before this exists.
