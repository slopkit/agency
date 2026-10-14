---
title: Grant the operator Owner in ensure-agent-members and ensure-agent-identities
status: "status::draft"
kind: task
parent: operator-session-lifecycle
spec: operator-agent
source_mr_iid: 39
split_from_mr_iid: 39
---
Parent epic: `operator-session-lifecycle` (MR !39). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M2 (source MR !36).

**Blocked by:** nothing hard — the code must run before M1 lands, so resolve the operator identity
defensively and skip cleanly when it is absent. `KIT_TOKEN_OPERATOR` only reaches the sessions once
M1's identity exists, but the grant can land first.

**Outcome:** each agency ensure job adds the operator's project permissions at the right level, and a
`--dry-run` proves it: the seven MR roles stay Maintainer, the operator is Owner, and the steward and
guardian paths are untouched.

**Why today it is silently skipped.** `scripts/ensure-agent-members.ts` filters
`identities.filter((id) => isAgentRole(id.role))` in `memberRoles()` and adds every hit as
`MAINTAINER` (40); `ensureProjectMember` is pinned to `MAINTAINER`. The operator is an
`IdentityRole`, not an `AgentRole` (M1), so it would never be added. In
`scripts/ensure-agent-identities.ts`, `accessForRole()` returns `{ group, projects }` and special-cases
only the steward (group Reporter 20 + two direct project Maintainers); the operator falls into the
group-Maintainer default.

## 1. `scripts/ensure-agent-members.ts`

- Keep `memberRoles()` at Maintainer for the seven `AgentRole`s, unchanged. Add the operator
  **separately**: `identityForRole("operator")` (from `src/agents/identities.ts`), added at Owner
  (50). Do not fold it into `memberRoles()` — that function's contract is "MR roles only" and
  `operator-role-and-acl` asserts it excludes the operator.
- Give `ensureProjectMember` an `accessLevel` parameter (it is currently pinned to `MAINTAINER`) and
  pass Maintainer for the MR roles, Owner for the operator.
- Skip cleanly when the operator identity is absent (M1 not merged) — log and continue, do not throw;
  the job must stay runnable before M1 lands. Keep `--dry-run` accurate: it must log the operator as
  Owner and the MR roles as Maintainer.

## 2. `scripts/ensure-agent-identities.ts`

- `accessForRole("operator")` → `{ group: 50, projects: {} }`: group Owner, no direct project
  entries, because the group grant already covers every enrolled project and a per-project list would
  drift. Extend the doc comment on `accessForRole` to name the operator alongside the steward.
- Verify the PAT creation path is unaffected: the operator gets the same `ensurePat` treatment as the
  other roles (the PAT is what `KIT_TOKEN_OPERATOR` copies) — confirm, do not change.
- Steward (20 + two projects) and guardian (default Maintainer) behavior must not move.

## 3. Record the rights decision in code, not just in the plan

Owner is strictly wider than the MR agents' project Maintainer and it runs against the direction of
epic `relay-and-token-hardening` (epic MR !39, "Decision — rights direction"). Put a short comment at
the operator branch of `accessForRole` and at the operator add in `ensure-agent-members.ts` saying
this is deliberate, that the spec asks for protected-branch edits and group-membership changes, and
that narrowing later is these two lines (M1/M3/M4 are unaffected). Do not narrow it here.

## Files

Changed: `scripts/ensure-agent-members.ts`, `scripts/ensure-agent-members.test.ts`,
`scripts/ensure-agent-identities.ts`, `scripts/ensure-agent-identities.test.ts`.
Do **not** touch: `src/agents/identities.ts`, `src/roles.ts`, `relay/**`, `src/runtime/**`, `layers/**`.

## Verify

- Unit: `memberRoles()` excludes the operator; the operator is added at 50 while the seven MR roles
  are added at 40; `accessForRole("operator").group === 50` with no project entries;
  `accessForRole("steward")` unchanged; absent operator identity does not throw.
- Dry-run (manual, after M1): `KIT_TOKEN_*` set, run both ensure jobs with `--dry-run`; logs show the
  operator at Owner, the MR roles at Maintainer, and the steward/guardian untouched.

## Acceptance

- [ ] `kit:ensure-agent-members --dry-run` logs the operator as Owner, the seven MR roles as
      Maintainer, and leaves steward/guardian untouched.
- [ ] `ensure-agent-identities --dry-run` logs the operator at group Owner with no per-project
      entries.
- [ ] Both jobs still run when the operator identity does not exist yet.
- [ ] The rights-direction decision is recorded as a comment next to the grant.
