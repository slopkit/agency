---
title: Create-time env has one home
status: "status::draft"
kind: task
parent: relay-wake-mechanism-seams
spec: janitor-wake-machinery-seams
source_mr_iid: 252
split_from_mr_iid: 252
mr_iid: 256
---
# Create-time env has one home

**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 5 of 5. Tasks 1–4 landed
first.

## Problem and evidence

Two builders answer "what env does a created session receive". `src/runtime/role-env.ts` is the home
`docs/checks.md` names for the daily-role rule. `relay/dispatch.ts:356` (`roleSessionEnv`) is a second
one, written later, and the two disagree on the empty case: without a token the relay returns nothing at
all (`:362`), while `roleCreateEnv` still returns the memory group (`src/runtime/role-env.ts:44`).

That difference is invisible in the relay's own test: the case at `relay/dispatch.test.ts:325` runs with
no `KIT_MEMORY_GROUP` in the env, so a merge that leaked the group into a token-less relay session
would pass.

## In scope

- One builder in `src/runtime/role-env.ts` that can express both answers its callers need: the relay
  omits the env entirely when it has no token, a daily lane still returns the memory group alone.
- The relay's second implementation is deleted, and `roleSessionEnv` goes with it — the one exported
  name the spec allows to disappear.
- The relay-side cases move next to the builder and keep their today's answers, with the empty case now
  set up to catch a leak.
- The `docs/checks.md` row for daily-role create-time env covers both callers.

## Out of scope

- The token, host and memory-group names, their precedence, and the `KIT_MEMORY_GROUP` fallback chain.
- Any other env a session receives, the Rig runtime's own mapping, and the role-specific extras
  (guardian/janitor commit SHA, steward search key).
- A new configuration key or environment variable.

## Risks and unknowns

- **The empty case can silently flip in either direction.** The relay must return nothing with a
  `KIT_MEMORY_GROUP` present and no token; a daily lane must return the group alone with the same env.
  Both cases are asserted with the same env object, and the MR body prints all three answers (token,
  group-only, nothing).
- **The extras are applied last and trimmed.** A merged builder that drops that order changes what the
  guardian and janitor forward. The existing extras case must pass unchanged.
- **Callers can pass an explicit env.** `roleCreateEnv` takes an env override, and the tests rely on it;
  a builder that reads `process.env` directly makes the empty case untestable without a side effect.

## Dependencies

Task 4 (`.slopkit/plans/tasks/a-session-named-in-the-runtime-module/plan.md`) — it rewrites the same
import surface in the dispatcher. This is the last task; it leaves no temporary re-export behind.

## Approach

One builder with an explicit option that says which empty answer the caller needs, rather than two
functions or a caller-side strip. The relay call site passes that option and nothing else changes; the
daily lanes keep their current call shape.

Rejected: leaving `roleSessionEnv` as a thin wrapper over the shared builder. The epic's point is one
home, and a wrapper is the second home a later author edits.

## Acceptance criteria

- A session created for an MR role receives the same env as before: with a role token, token, host and
  memory group.
- A relay with `KIT_MEMORY_GROUP` set and no token forwards nothing at all — no env object.
- A daily lane with the same env and no token still receives the memory group alone.
- The role-specific extras (guardian/janitor commit SHA, steward search key) are still applied last and
  trimmed.
- Nothing in the relay exports `roleSessionEnv` any more, and no other name a caller imports changed.
- `docs/checks.md` describes one builder for both callers.

## Proof

- `npm test`, `npm run check:types` and `npm run lint` on the branch, suite total unchanged from `main`.
- The three env answers printed in the MR body: relay with token, relay with the memory group and no
  token (`undefined`), daily lane with the same env (the group).
- `git grep -n roleSessionEnv` returns nothing outside the epic's own plan text.
- The dispatcher's remaining line count and export list beside `main`'s, so the claim that five
  mechanisms left is checkable.

## Open decisions

None.
