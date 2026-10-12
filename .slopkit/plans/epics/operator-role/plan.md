---
title: Operator role exists and runs
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
---
**What to build:** A `kit-operator` identity with an avatar and PAT CI var, an OpenCode layer composed into the operator's Rig session root, an operator ACL, and the published image `repo.slopkit.dev/agency-operator:latest`. After this milestone the operator is creatable by hand with the runtime CLI and can answer a prompt about any project the token sees.

**Blocked by:** None. Can start immediately.

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M1 (MR !36). Answers to the four sizing questions are in the MR notes (2026-10-12T11:01).

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: one separately testable slice — the role and its permissions exist and a session runs — that ships before the global session or the subscription loop.

## Problem

- The operator is a new `KitRole` (`operator`), **not** an `AgentRole`. It has no status-machine edges and must not appear in `ALL_AGENT_ROLES` or `roleFromLabels`; `resolveDispatchRoles` must never return it from labels. It **is** reachable by `@kit-operator` mention, which `parseKitMentions` already supports once the identity exists.
- "Harness is opencode" is satisfied by composing the Rig **OpenCode layer** into the operator's session root, the same way the tester composes `chromium`/`agent-browser`. This repo does not vendor an OpenCode harness and must not revive `src/agent/opencode.ts`. Flue remains the agent module; OpenCode is a tool the session can drive, not a second runtime.
- Layer compose: `devenv`, `gitlab`, and the OpenCode layer, on top of `role.nix`'s `unslop` + `agency`. DeepSeek is already the default model; no override.
- New session name helper `agencyOperatorSessionName(conversationId)` in `src/runtime/session.ts`, prefix `agency-operator-`.

## Open question to settle first

Confirm the OpenCode layer name against the pinned `slopkit/rig` before this epic closes and add it to `extraLayerModules` in `agents/agency-operator/flake.nix`. If the layer does not exist, this layer compose is the one thing to renegotiate with the human — not the rest of the spec.

## ACL

Operator gets: `mr.comment`, `mr.setStatus`, `mr.openDraft`, `mr.merge`, `git.pushBranch`, `spec.splitToPlans`, `session.transcripts`, `web.search`, all `memory.*`, plus `session.stop` (M4) and `session.subscribe` (M3). It deliberately does **not** get `mr.setStatus` restricted by the state machine. Decide whether to reuse `createSetStatusTool` with a bypass or add an operator variant, and write the decision in the plan.

## Files (starting points)

- `src/agents/identities.ts` (+ avatar via `scripts/fetch-agent-avatars.ts`, `agents/avatars.nix`)
- `src/roles.ts`, `src/gitlab/labels.ts` (only if a role enum is reused)
- `src/tools/acl.ts`, `src/tools/types.ts` if a new `ToolName` needs declaring
- `src/agents/operator.ts`, `layers/agency` if the OpenCode layer must be reached from here
- `agents/agency-operator/{default.nix,flake.nix}`, `agents/role-outputs.nix` if a new input is needed
- `scripts/ci-publish-agents.sh` picks the new role up from the directory name.

## Acceptance

- [ ] `kit-operator` exists with an avatar, a PAT CI var, and a Rig image `repo.slopkit.dev/agency-operator:latest` published by `publish-agents` with no special-casing.
- [ ] The operator session root contains the OpenCode layer; a session can run an OpenCode command.
- [ ] `resolveDispatchRoles` never returns `operator` for any label set; `@kit-operator` in a note returns it.
- [ ] ACL test asserts the exact tool list, including that the operator does not get tools it should not have.

## Verify

- Unit: ACL table, `resolveDispatchRoles` exclusion, session-name helper.
