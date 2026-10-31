---
title: Operator session lifecycle and global scope
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
mr_iid: 39
---
**What to build:** One long-lived session per human conversation (`agency-operator-<conversationId>`), a conversation-scoped checkout of `slopkit/chat-stack` that can clone and switch projects, and the group Owner grant wired into `ensure-agent-members`.

**Blocked by:** Epic `operator-role` (M1). This epic consumes `KitRole`/`IdentityRole`=`operator`, the ACL row, the identity (`KIT_TOKEN_OPERATOR`), and the published `repo.slopkit.dev/agency-operator:latest` image. None of those exist in the tree yet; do not start M2 work until M1 has merged.

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M2 (MR !36).

## Delivery shape

- Size: medium
- Shape: epic + tasks (3 when this MR merges)
- Rationale: the session lifecycle and its global scope are one shippable slice; the subscription loop (M3) and session control (M4) are worthless until the operator session exists. Three tasks map to the three independent deliverables below.

## Decisions (confirmed with the human, 2026-10-12)

- **Entry point:** started from the **Rig runtime UI** (start a conversation) and by an **`@kit-operator` mention**. No dedicated CI job.
- **Clone strategy:** the session workdir clones **`slopkit/chat-stack`**; the operator clones another project on demand (one checkout per project, created lazily).

## What already exists (verified against the tree)

- `src/runtime/steward-env.ts` and `src/runtime/guardian-env.ts` are the template for `operator-env.ts`: build a `Record<string,string>`, return `undefined` when it would be empty, hardcode `GITLAB_HOST` last.
- `src/runtime/session.ts` holds the name helpers (`agencyStewardSessionName`, `agencyGuardianSessionName`, prefixes). The operator helper belongs here, next to them.
- `src/cli/guardian-daily.ts` is the entry-point template: `RuntimeClient.fromEnv`, `getByName` → prompt if live else recreate, `create({ name, agent, backend: "nix", work, workdir, env })`.
- `src/agent-ci/conversation-id.ts` holds `stewardConversationId` / `guardianConversationId`. The operator conversation id belongs here.
- `scripts/ensure-agent-members.ts` filters `identities.filter((id) => isAgentRole(id.role))` at `memberRoles()` and adds every hit as `MAINTAINER` (40). The operator is an `IdentityRole`, not an `AgentRole`, so today it would be silently skipped.
- `scripts/ensure-agent-identities.ts` `accessForRole()` returns `{ group, projects }`; roles default to group Maintainer, the steward is special-cased to group Reporter + two direct project Maintainers — the pattern the operator's wider grant mirrors.
- `relay/server.ts:404` forwards `input.env` as `x-kit-session-env`; the relay must forward the operator env the same way (see Task 3).
- `src/dispatch/mentions.ts` (`parseKitMentions`) and `src/dispatch/resolve-roles.ts` (`resolveDispatchRoles`) already accept any `KitRole`, so `@kit-operator` parses once M1 adds the role — the work is the operator-specific **routing** (conversation-scoped session, not MR-scoped).

## Approach

### Task 1 — session name + conversation id + env helper

- `src/runtime/session.ts`: add `agencyOperatorSessionName(conversationId)` → `agency-operator-<conversationId>` and `agencyOperatorSessionPrefix()`. The human picks the id; reject empty/unsafe ids the same way the steward helper guards dates.
- `src/agent-ci/conversation-id.ts`: add `operatorConversationId(conversationId)` → `kit-operator-<conversationId>`.
- `src/runtime/operator-env.ts` (new, mirrors `steward-env.ts`): forward, in order, `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN`, `KIT_MEMORY_GROUP` (falling back to `CI_PROJECT_NAMESPACE`), and `FLUE_DATABASE_URL` (needed for transcripts without a tunnel). Hardcode `GITLAB_HOST` (default `gitlab.techtailors.net`) last. Return `undefined` when the map is empty.
- Tests: `src/runtime/operator-env.test.ts` mirrors `guardian-env.test.ts` — forwards token + host, forwards memory group and DSN when present, returns `undefined` when neither token nor DSN is present.

### Task 2 — group Owner grant in the ensure jobs

- `scripts/ensure-agent-members.ts`: keep `memberRoles()` at Maintainer for the seven `AgentRole`s (unchanged) and add the operator **separately** at Owner (50). Give `ensureProjectMember` an `accessLevel` parameter (it is currently pinned to `MAINTAINER`); resolve the operator identity via `identityForRole("operator")` and skip cleanly if M1's identity is absent (so the job stays runnable before M1 lands).
- `scripts/ensure-agent-identities.ts`: `accessForRole("operator")` returns group Owner + no direct projects (group Owner already covers enrolled projects), so the group grant matches the per-project one. Extend the doc comment on `accessForRole` to name the operator alongside the steward.
- This is the "each agency ensure job adds project permissions to operator" requirement. The steward and guardian paths must be untouched.
- Tests: extend `ensure-agent-members.test.ts` and `ensure-agent-identities.test.ts` with the operator-at-Owner / others-unchanged assertions.

### Task 3 — entry point + trigger, and the `AGENTS.md` row

**Entry point (decided by the human, 2026-10-12):** the operator is started from the **Rig runtime UI** (start a conversation) or by **mentioning `@kit-operator`**. No dedicated CI job.

- Rig UI: a human starts a conversation in the runtime UI; no CLI is required for the happy path. If a CLI is kept at all it is a thin wrapper for scripting, not the primary entry point — do not gate the acceptance on it.
- Mention trigger: `parseKitMentions` (`src/dispatch/mentions.ts`) and `resolveDispatchRoles` (`src/dispatch/resolve-roles.ts`) already accept any `KitRole`, so once M1 adds `operator` to `KitRole`, an `@kit-operator` mention in a note resolves to the operator. The work here is the **routing**, not the parsing: a mention normally creates an **MR-scoped** session (`agency-<project>-<iid>-operator`), but the operator has **no project scope** — the relay must route an operator mention to the conversation-scoped session `agency-operator-<conversationId>` instead. Derive the conversation id deterministically (e.g. from the mentioning note's MR/thread), or keep one global conversation; state the choice in the plan and cover it with a relay test.
- Workdir / clone strategy (decided by the human, 2026-10-12): the session workdir clones **`https://gitlab.techtailors.net/slopkit/chat-stack`**, not `slopkit/agency`. The operator works out of chat-stack and clones another project when it decides to work there. One checkout per project under the session workdir, created lazily on demand; state it in the prompt so the session does not re-clone every turn.
  - `src/cli/operator-start.ts` (optional thin wrapper, modeled on `src/cli/guardian-daily.ts`): `getByName(agencyOperatorSessionName(id))`, prompt if `running`/`idle`/`creating`, else `create({ name, agent: "repo.slopkit.dev/agency-operator:latest", backend: "nix", work: { prompt, context: { conversationId: operatorConversationId(id) } }, workdir: { kind: "clone", url: "https://gitlab.techtailors.net/slopkit/chat-stack", ref: <default branch> }, env: operatorCreateEnv(process.env) })`.
- Relay: `relay/server.ts` forwards `x-kit-session-env` today; add the operator-env forwarding for the mention path the same way it does for the steward, and route the operator mention to the conversation-scoped session name.
- `AGENTS.md`: add the operator row to the agent table, note that it is **not label-dispatched**, and that it is started from the Rig runtime UI or by an `@kit-operator` mention.

### Decision — rights direction (record, do not narrow)

The operator's PAT (`KIT_TOKEN_OPERATOR`) is group **Owner** on `slopkit` and, via that group grant, Owner on every enrolled project. This is strictly wider than the MR agents' Maintainer-on-project rights and it reverses the direction of epic `relay-and-token-hardening`, which is shrinking agent token blast radius. The spec asks for Owner explicitly ("edit a protected branch", "change group membership"). Recorded here as a decision so it is not narrowed back to Maintainer by accident. If a human later narrows it, `accessForRole("operator")` and the `memberRoles()` split in Task 2 are the one/two lines to change; M1, M3 and M4 are unaffected.

## Files (starting points)

- `src/runtime/session.ts` (name + prefix), `src/runtime/operator-env.ts` (new), `src/runtime/operator-env.test.ts` (new)
- `src/agent-ci/conversation-id.ts` (+ test)
- `src/cli/operator-start.ts` (optional thin wrapper), `relay/server.ts` + `relay/dispatch.ts` (operator mention routing + env forwarding)
- `scripts/ensure-agent-members.ts` (+ test), `scripts/ensure-agent-identities.ts` (+ test)
- `AGENTS.md`

## Acceptance

- [ ] Starting a conversation (Rig runtime UI) creates one session `agency-operator-<conversationId>`; a second prompt reuses it (no second `create`).
- [ ] An `@kit-operator` mention routes to the conversation-scoped operator session, not an MR-scoped one.
- [ ] The session workdir is a clone of `slopkit/chat-stack`; the session can open an MR in a project that is not its clone (global token).
- [ ] `kit:ensure-agent-members` run with `--dry-run` logs the operator as Owner, the seven MR roles as Maintainer, and the steward and guardian as untouched.
- [ ] `ensure-agent-identities` `--dry-run` logs the operator at group Owner.
- [ ] `operatorCreateEnv` forwards the token and host, forwards memory group and DSN when present, and returns `undefined` when neither token nor DSN is present.
- [ ] `AGENTS.md` documents the operator row and that it is not label-dispatched (started from the Rig UI or an `@kit-operator` mention).

## Verify

- Unit: `agencyOperatorSessionName`, `operatorConversationId`, `operatorCreateEnv`, `memberRoles()` excludes the operator (added separately at Owner), `accessForRole("operator").group === 50`, relay operator-mention routing.
- Dry-run manual: `KIT_TOKEN_*` set, run both ensure jobs with `--dry-run`; confirm the log lines above.
- Manual: one real conversation started from the Rig runtime UI where the operator opens an MR in a project that is not its clone.

## Risks

- **Rights direction.** Owner is a real capability increase while `relay-and-token-hardening` argues the other way. The grant is one function in Task 2; narrowing it later does not touch M1/M3/M4.
- **M1 coupling.** The operator identity, ACL, and image come from M1. The mention path and the `create` call fail until `repo.slopkit.dev/agency-operator:latest` is published; Task 2 must skip cleanly when the identity is missing.
- **Mention routing.** A mention normally creates an MR-scoped session; the operator has no project scope, so the relay must route `@kit-operator` to the conversation-scoped session. Getting this wrong creates a stray per-MR operator session; cover it with a relay test.
