---
name: add-agent-role
description: Use when adding a new agency agent role or lane, changing which kinds a role may merge or which status edges it owns, giving a role a daily schedule, or rolling out a role's `bot-*` identity and token (`kit:ensure-identities`, `kit:ensure-agent-members`, `kit:ensure-*-schedule`, `KIT_ADMIN_TOKEN`).
---

# Adding or changing an agent role

A new role earns its place only by owning a distinct lane: a kind it merges, or an output no other
role writes. Check that first; most new behaviour belongs in an existing role's skill.

The commits that added the janitor and the indexer are the worked examples:
`git log --diff-filter=A --format='%h %s' -- agents/agency-janitor agents/agency-indexer`, then
`git show --stat <sha>`.

## Code

Work through every item; a role missing from one of them fails late, in a live session.

1. `src/roles.ts`: the role constant and its place in `KitRole` (MR roles are also `AgentRole`;
   the steward, operator and indexer are not, and own no status edge).
2. `src/agents/identities.ts`: the `bot-<role>` user and persona, with its pinned DiceBear Micah
   avatar. The PNG goes in `src/identities/avatars/` (`scripts/fetch-agent-avatars.ts`) and the
   public URL in `agents/avatars.nix`.
3. `src/agents/<role>.ts` and `src/skills/<role>/SKILL.md`. Rerun `scripts/sync-operator-skills.sh`:
   the operator layer carries a byte-identical mirror of `src/skills/` and a test checks it.
4. `src/tools/acl.ts`: the role's tool row. Status edges in `src/gitlab/status-machine.ts`, and the
   merge lane, if any, in `src/tools/core/gitlab-actions.ts`.
5. `agents/agency-<role>/{default,flake}.nix` (the directory name is the image name; declare every
   layer as an input) and the role's description in the root `flake.nix`. `publish-agents` picks
   up every `agents/agency-*` directory by itself.
6. Dispatch: `relay/dispatch.ts` and `src/dispatch/resolve-roles.ts` for how the role is woken;
   a conversation-scoped role also needs its session name in `src/runtime/session.ts`.
7. A daily lane: a `kit:<role>-review` job and a `kit:ensure-<role>-schedule` job in
   `templates/gitlab-ci/agentic.yml`, its entry in `scripts/daily-lanes.ts` (a test checks the
   catalog against both CI files), and the session through `dispatchDailySession`
   (`src/runtime/daily-session.ts`) with its env through `roleCreateEnv` (`src/runtime/role-env.ts`).
8. `deploy.nix` forwards `KIT_TOKEN_<ROLE>` to the relay; add the name to `GUARD_REQUIRED_REFS` in
   `.gitlab-ci.yml` (and `scripts/assert-required-env.ts`) only once the relay actually reads it.
9. Docs: the role's section in `docs/agency-prompts-and-skills.md`, its line in `docs/guide.md`,
   and its schedule in `docs/maintenance-checks.md`.

## Rollout, after the merge

All of these are manual jobs on a default-branch pipeline, run in this order.

1. `kit:ensure-identities` in `slopkit/agency` mints the `bot-<role>` user, avatar, group membership
   and the `KIT_TOKEN_<ROLE>` group variable on `slopkit`. Creating a user is an admin API, so the
   job reads `KIT_ADMIN_TOKEN` (an instance-admin PAT with `api` scope, a group variable), not the
   cleanup token. The `KIT_TOKEN_*` variables stay unprotected: the relay and child MR branches must
   see them. If the user exists but the variable does not, the script refuses to mint a PAT without
   `--rotate`.
2. Redeploy the relay so it picks up the new `KIT_TOKEN_<ROLE>`. Until the token exists, the role's
   daily job fails with a named message and a relay-dispatched session has no GitLab credential.
3. `kit:ensure-agent-members` in each enrolled project grants the project membership.
4. `kit:ensure-<role>-schedule` in each enrolled project creates the cron row and its gate variable.
   Play it with `KIT_SCHEDULE_DRY_RUN=1` first to preview what it would delete
   (`docs/maintenance-checks.md` § Which schedule belongs to which lane).
5. Optional: give the role a Rig child token (`docs/rig-child-tokens.md` § Rollout).

Done when a real wake of the role posts as `bot-<role>` and, for a daily role, its scheduled job is
green with a session behind it.
