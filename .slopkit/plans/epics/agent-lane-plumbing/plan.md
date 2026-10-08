---
title: "Unstrand the agent lanes: dispatch agent-opened MRs, fix session GitLab, restore steward evidence and wiki rights"
status: "status::draft"
kind: epic
spec: steward-lane-plumbing
source_mr_iid: 11
split_from_mr_iid: 11
---
# Unstrand the agent lanes: dispatch agent-opened MRs, fix session GitLab, restore steward evidence and wiki rights

**What to build:** An MR opened by an agent wakes the next role on its own, and a dispatch that
fails says so on the MR instead of dying in a pod log. A session running in that lane talks to
`gitlab.techtailors.net` rather than gitlab.com and can see the kit-memory group. The steward can
read its own per-session evidence from the Flue ledger and push its daily page to the wiki.

**Blocked by:** None. Can start immediately.

**Source:** `.slopkit/specs/steward-lane-plumbing/SPEC.md`, steward review 2026-10-08, Items 1-5.
`278eddd` (daily dispatch) and `03d5aa3` (memory group forwarded to daily lanes) already landed;
do not redo them.

## Delivery shape

- Size: medium
- Shape: epic + tasks (3 when this MR merges)
- Rationale: one repo and one outcome (agent lanes move on their own), five independently
  shippable fixes that do not need to land together.

## Suggested tasks (scaffolder: follow this, do not fan out)

1. **Relay dispatches agent-opened MRs, and reports dispatches that fail** (Items 1 and 4).
   In `relay/server.ts`, extend the `action === "open"` branch: when the actor is an agent
   (`isKitAgentUsername`) and `resolveDispatchRoles({ labels })` is non-empty, dispatch every
   resolved role; human-opened MRs keep today's gate. In `relay/dispatch.ts`, post one MR note
   when a dispatch cannot be delivered (the `triggerWork` throw and the `recoverIfCreateFails`
   timeout), reusing the `postMrNote` dependency the documenter path already uses. In
   `src/integration/workflow-wait.ts`, GET `${relayUrl}/api/state` before throwing on a deadline
   and print this project/MR's events; derive `relayUrl` from the `KIT_WEBHOOK_URL` the test
   already resolves. Tests: `open` by `kit-scaffolder` on `kit::task,status::draft` dispatches the
   planner, the same labels opened by a human do not; drop the two "relay ignores MR open"
   comments in `tests/workflow.integration.ts` and keep a case that the explicit kick still works.
2. **Sessions resolve this GitLab instance and reach the memory group** (Item 2). Swap the order
   in `toolContextFromEnv()` (`src/agents/shared.ts`) and `memoryConfigFromEnv()`
   (`src/memory/gitlab-api.ts`) so `GITLAB_HOST` wins over an inherited `CI_API_V4_URL`. Give
   `agents/agency-steward/default.nix` `agent.compose = [ layers.gitlab layers.brave-search ];`
   so the kit gitlab layer's `gitlab.com` default cannot beat the agency layer. Add
   `KIT_MEMORY_GROUP` (default `slopkit`, not a secret) to `layers/agency/default.nix` and forward
   the group plus host pair in `roleSessionEnv()` (`relay/dispatch.ts`, that function only; the
   failure-note path belongs to the relay task). Tests for the resolution order and the forwarded
   group and host.
3. **Steward evidence query and wiki write path** (Items 3 and 5). Fix `SUBMISSIONS_SQL` in
   `src/tools/session-transcripts.ts` to compare epoch milliseconds (`accepted_at` / `settled_at`
   are `BIGINT` in the Flue schema) and read `last_at` as a number in
   `collectTranscriptSummary`. In `scripts/ensure-agent-identities.ts`, `accessForRole()` gives the
   steward `MAINTAINER` on `slopkit/kit-memory` instead of `30`, pinned by
   `scripts/ensure-agent-identities.test.ts`; note in the MR body that
   `kit:ensure-agent-identities` must be rerun on the default branch. If the read-only intent turns
   out to be deliberate, the fallback is `src/memory/repo.ts`: on a protected-branch rejection,
   push a branch and open an MR, and say so in the tool output. Tests: a `last_at` epoch-ms case
   for session order and window selection, an assertion that `SUBMISSIONS_SQL` no longer contains
   `now() - (`.

## Out of scope

- `slopkit/agency!4` and any other label or auto-merge decision on an existing MR.
- Moving the lane handoff out of the relay; it stays the only dispatcher.
- Redoing `278eddd` (daily `work.context` dispatch) or `03d5aa3` (memory group on create).
- Widening any other `kit-*` identity's access.

## Files (starting points)

- `relay/server.ts`, `relay/server.test.ts`
- `relay/dispatch.ts`
- `src/agents/shared.ts` (`toolContextFromEnv`), `src/memory/gitlab-api.ts` (`memoryConfigFromEnv`)
- `src/tools/session-transcripts.ts` and its test
- `scripts/ensure-agent-identities.ts` and its test, `src/memory/repo.ts` (fallback only)
- `layers/agency/default.nix`, `agents/agency-steward/default.nix`
- `src/integration/workflow-wait.ts`, `tests/workflow.integration.ts`

## Acceptance

- [ ] An MR opened by a `kit-*` agent with dispatchable labels wakes the mapped role with no
      human label click; a human-opened MR with the same labels does not.
- [ ] A dispatch that cannot be delivered leaves a note on the MR naming the role and the reason.
- [ ] An integration deadline failure prints this project/MR's relay events before it throws.
- [ ] With `GITLAB_HOST` set and `CI_API_V4_URL=https://gitlab.com/api/v4` inherited, both
      `toolContextFromEnv()` and `memoryConfigFromEnv()` return the self-hosted API URL.
- [ ] A steward session sees `KIT_MEMORY_GROUP` and posts GitLab-backed tool calls to
      `gitlab.techtailors.net`.
- [ ] `session_transcripts` returns rows against the installed BIGINT Flue schema, in time order
      and inside the requested window.
- [ ] The steward can push a memory page to `slopkit/kit-memory` `main` (or the tool opens an MR
      and says so). The identity level is pinned by a test.
- [ ] `npm run check:types`, `npm test` and `npm run lint` pass.

## Verify

- Unit tests for the relay open branch, the failed-dispatch note, both env resolvers, the
  transcript SQL and summary, and the identity access map.
- Integration: a freshly opened agent task MR gets picked up without a `kickKitStatusDispatch()`
  call; the existing kick path still works.
