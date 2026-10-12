---
title: Operator session lifecycle and global scope
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
---
**What to build:** One long-lived session per human conversation (`agency-operator-<conversationId>`), a conversation-scoped checkout that can clone and switch projects, and the group Owner grant wired into `ensure-agent-members`.

**Blocked by:** Epic `operator-role` (M1).

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M2 (MR !36).

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: the session lifecycle and its global scope are one shippable slice; the subscription loop is worthless until the operator session exists.

## Approach

- Session name `agency-operator-<conversationId>`; conversation id `kit-operator-<conversationId>`. The human picks the id. One session serves many projects.
- `operatorCreateEnv` forwards `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN`, `GITLAB_HOST`, the memory group, and `FLUE_DATABASE_URL` so transcripts work without a tunnel. Same shape as the steward helper, tested the same way.
- The session workdir is a scratch clone of `slopkit/agency`, not a single project. The operator clones another project when it decides to work there. State the clone strategy in the plan: one checkout per project under a work dir, or re-clone per target.
- `scripts/ensure-agent-members.ts` grows an explicit operator path: `memberRoles()` keeps Maintainer for the seven `AgentRole`s, and the operator is added separately at Owner (40 → Owner is 50). `ensure-agent-identities.ts` gets the same split so the group grant matches. This is the "each agency ensure job adds project permissions to operator" requirement.
- Entry point: a human starts the session once (manual CI job or a runtime CLI call), then talks to it through the Rig session prompt. Confirm the entry point with the human in the plan's first task; the brief does not name one and the operator is not MR-driven.
- `AGENTS.md` gains the operator row in the agent table and a note that it is not label-dispatched.

## Rights direction (do not narrow quietly)

The operator's PAT (`KIT_TOKEN_OPERATOR`) is group **Owner** on `slopkit` and direct Owner on every enrolled project. That is strictly wider than the MR agents' Maintainer-on-project rights and it reverses the direction of epic `relay-and-token-hardening`, which is shrinking agent token blast radius. Owner is what the brief asks for and what "edit a protected branch" or "change group membership" needs. The planner must record this as a decision, not narrow it back to Maintainer by accident. If a human later narrows it, this grant is the one line to change; M1, M3 and M4 are unaffected.

## Files (starting points)

- `src/runtime/session.ts`, `src/runtime/operator-env.ts` (new, mirrors `steward-env.ts` / `guardian-env.ts`)
- `src/cli/operator-start.ts` (new entry point), `templates/gitlab-ci/agentic.yml` and/or `relay/server.ts` for the trigger
- `scripts/ensure-agent-members.ts`, `scripts/ensure-agent-identities.ts`, `AGENTS.md`

## Acceptance

- [ ] Starting a conversation creates one session `agency-operator-<conversationId>`; a second prompt reuses it.
- [ ] The session can open an MR in a project that is not its clone.
- [ ] `kit:ensure-agent-members` run with `--dry-run` logs the operator as Owner, the seven MR roles as Maintainer, and the steward and guardian as untouched.
- [ ] `operatorCreateEnv` forwards the token and host and returns undefined when neither is present.

## Verify

- Unit: session-name helper, `operatorCreateEnv`.
