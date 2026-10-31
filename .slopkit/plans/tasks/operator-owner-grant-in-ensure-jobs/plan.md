---
title: Grant the operator Owner in ensure-agent-members and ensure-agent-identities
status: "status::draft"
kind: task
parent: operator-session-lifecycle
spec: operator-agent
source_mr_iid: 39
split_from_mr_iid: 39
mr_iid: 48
---
Parent epic: `operator-session-lifecycle` (MR !39). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M2 (source MR !36).

**Blocked by:** nothing hard — the code must run before M1 lands, so resolve the operator identity
defensively and skip cleanly when it is absent. `KIT_TOKEN_OPERATOR` only reaches the sessions once
M1's identity exists, but the grant can land first.

**Outcome:** each agency ensure job adds the operator's project permissions at the right level, and a
`--dry-run` proves it: the seven MR roles stay Maintainer, the operator is Owner, and the steward and
guardian paths are untouched.

**Scope check.** The seven MR roles are `ALL_AGENT_ROLES` (`scaffolder`, `planner`, `developer`,
`reviewer`, `tester`, `documenter`, `guardian`) — `guardian` is one of them, so it already flows
through `memberRoles()` at Maintainer (the existing test asserts exactly this). "Seven MR roles"
means those seven, not seven plus steward. Steward and operator are the two non-`AgentRole`
identities and neither is added by `memberRoles()`.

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
  pass `MAINTAINER` for the MR roles, `OWNER` for the operator. The dry-run log line currently says
  "as maintainer" — make it print the level (or the level name) so the Owner line is visible in
  `--dry-run`; do not leave a hardcoded "maintainer" string.
- Skip cleanly when the operator identity is absent (M1 not merged) — `identityForRole("operator")`
  returns `undefined`; log and continue, do not throw. The job must stay runnable before M1 lands.
  This mirrors the existing "user not found → skip" branch: `findUserId` already returns `null` and
  the loop `continue`s, so the identity-absent case is just "do not iterate a missing identity".
- Keep `--dry-run` accurate: it must log the operator as Owner and the seven MR roles as Maintainer.

### Why the per-project Owner grant when the group grant already covers it

`accessForRole("operator")` (§2) makes the operator a **group Owner on `slopkit`**, which already
implies Owner on every project in the group, including enrolled children. The per-project add here is
therefore belt-and-braces, and deliberately kept:

- `kit:ensure-agent-members` is a **manual job run per project** (`templates/gitlab-ci/agentic.yml`,
  current `CI_PROJECT_ID`) — it does not assume the project sits under `slopkit` (test projects live
  under `slopkit/dev-agency`, and a self-hosted child could be elsewhere). A direct grant makes the
  job's own output provable regardless of where the project lives.
- It is idempotent (`POST` → 409/400 → `PUT`), so re-running costs nothing and never downgrades the
  group-level Owner.

Do not "simplify" by dropping the per-project grant to rely on the group — that would make
`--dry-run` on an out-of-group project lie.

## 2. `scripts/ensure-agent-identities.ts`

- `accessForRole("operator")` → `{ group: 50, projects: {} }`: group Owner, no direct project
  entries, because the group grant already covers every enrolled project and a per-project list would
  drift. Add the operator branch **before** the `MAINTAINER` default return and use the literal `50`
  (or a new `OWNER = 50` const next to `MAINTAINER`); do not reuse `MAINTAINER`. Extend the doc
  comment on `accessForRole` to name the operator alongside the steward.
- Verify the PAT creation path is unaffected: the operator gets the same `ensurePat` treatment as the
  other roles (the PAT is what `KIT_TOKEN_OPERATOR` copies) — confirm, do not change. `main()` loops
  every `AGENT_IDENTITIES`, so `operator` (from M1) is picked up once it exists; no loop change.
- Steward (20 + two projects) and guardian (default Maintainer 40) behavior must not move. `guardian`
  is an `AgentRole` with no special case, so it keeps the `{ group: 40, projects: {} }` default.

## 3. Record the rights decision in code, not just in the plan

Owner is strictly wider than the MR agents' project Maintainer and it runs against the direction of
epic `relay-and-token-hardening` (epic MR !39, "Decision — rights direction"). Put a short comment at
the operator branch of `accessForRole` and at the operator add in `ensure-agent-members.ts` saying
this is deliberate, that the spec asks for protected-branch edits and group-membership changes, and
that narrowing later is these two lines (M1/M3/M4 are unaffected). Do not narrow it here.

## Files

Changed: `scripts/ensure-agent-members.ts`, `scripts/ensure-agent-members.test.ts`,
`scripts/ensure-agent-identities.ts`, `scripts/ensure-agent-identities.test.ts`.
Do **not** touch: `src/agents/identities.ts`, `src/roles.ts`, `relay/**`, `src/runtime/**`,
`layers/**`, `templates/gitlab-ci/agentic.yml`.

Test edits the developer must make (the current suites have no operator-at-Owner case):

- `ensure-agent-members.test.ts`: keep the two existing blocks (they already assert `memberRoles()`
  excludes `operator` and includes `guardian`). Add a case that drives the add path with a stubbed
  identity list and asserts the MR roles get 40 and the operator gets 50 — if the add path is not
  exported today, export the piece that computes `{ identity, accessLevel }` pairs (or the operator
  resolution helper) rather than reaching into `main()`. If exporting is too invasive, cover it in
  `accessForRole`-style pure helpers and note that the dry-run line is the integration proof.
- `ensure-agent-identities.test.ts`: add `expect(accessForRole("operator")).toEqual({ group: 50,
  projects: {} })` and assert `accessForRole("guardian")` stays `{ group: 40, projects: {} }`. The
  existing `steward` case already guards that path.

## Verify

- Unit: `memberRoles()` excludes the operator; the operator is added at 50 while the seven MR roles
  are added at 40; `accessForRole("operator").group === 50` with no project entries;
  `accessForRole("steward")` and `accessForRole("guardian")` unchanged; absent operator identity does
  not throw. Run `npm test` and `npm run lint` (strip-only TS: no constructor parameter properties).
- Dry-run (manual, after M1): `KIT_TOKEN_*` set, on the default branch run `kit:ensure-agent-members`
  and `ensure-agent-identities` with `--dry-run`; logs show the operator at group/project Owner, the
  seven MR roles at Maintainer, and the steward/guardian untouched.

## Risks

- **M1 coupling.** The operator identity (`identityForRole("operator")`) only exists once M1 merges.
  This task must not assume it: resolve defensively and skip. Its unit tests must therefore not
  depend on the operator being present in the real `AGENT_IDENTITIES` — pass a stubbed list.
- **Wrong level slip.** Reusing `MAINTAINER` (40) for the operator, or letting `memberRoles()` absorb
  the operator, both silently downgrade/reframe the grant; the tests above pin 50 vs 40 so the slip
  is red.
- **Rights direction.** Owner is wider than the MR agents' Maintainer and runs against epic
  `relay-and-token-hardening`. This is deliberate (spec: "edit a protected branch", "change group
  membership") and recorded in code (§3). Do not narrow it here.

## Acceptance

- [ ] `kit:ensure-agent-members --dry-run` logs the operator as Owner, the seven MR roles as
      Maintainer, and leaves steward/guardian untouched.
- [ ] `ensure-agent-identities --dry-run` logs the operator at group Owner with no per-project
      entries.
- [ ] Both jobs still run when the operator identity does not exist yet.
- [ ] The rights-direction decision is recorded as a comment next to the grant.
