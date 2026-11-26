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
# Create-time env has one home, and no session's env changes

**Outcome:** one builder in `src/runtime/role-env.ts` answers "what env does a created session
receive", for the relay's trigger path and for the daily lanes that already call it, and the relay's
own copy is gone. Each caller still gets today's answer: a relay with no token forwards no env at
all, even with a memory group resolvable; a daily lane with the same env still forwards the group
and the host.
**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 5 of 5. Tasks 1–4 landed
first.
**Spec:** `.slopkit/specs/janitor-wake-machinery-seams/SPEC.md`, "Identity and env move to existing
homes" — the deletion of `roleSessionEnv` is the one exported name the spec allows to go.

## Problem and evidence

Two builders answer the same question, and they disagree on the empty case. `roleSessionEnv`
(`relay/dispatch.ts:356`) returns `undefined` the moment there is no token (`:361`);
`roleCreateEnv` (`src/runtime/role-env.ts`) skips the emptiness check when only the memory group
resolved (`:40`–`:41`), so it returns the group and the host.

The difference is invisible in the relay's own test. The empty case at `relay/dispatch.test.ts:333`
runs with `{}` — no `KIT_MEMORY_GROUP` — so a builder that leaked the group into a token-less relay
session would still pass it.

This is the row `docs/checks.md:80` records as the one home for the daily-role env rule, so a
maintainer reading the map edits a file that is no longer the only implementation. The relay also
reaches the shared rule by a third route already: its steward and indexer create paths go through
`stewardCreateEnv` (`relay/dispatch.ts:1020`) and `indexerCreateEnv` (`:1144`). In one file there
are three call shapes for a rule the checks map calls one.

## In scope

- One builder that expresses both empty answers, with the caller stating which one it needs rather
  than the builder guessing from what it was handed.
- The relay's trigger path uses that builder; `roleSessionEnv` is deleted, not wrapped and not
  re-exported.
- The relay-side env cases move beside the builder and keep their current answers, with the empty
  case set up so a leaked memory group fails it.
- One trigger-path case: a relay with a resolvable group and no role token creates the session with
  no env payload.
- The `docs/checks.md` create-time env row names one builder serving both the relay trigger path and
  the daily lanes.

## Out of scope

- The three variable names, their precedence, the `GITLAB_HOST` default, and the
  `KIT_MEMORY_GROUP` fallback chain.
- The other create-time env builders' inputs and outputs (steward, operator, indexer,
  guardian, janitor, documenter extras).
- Session names, payload, prompts, log lines, retry timing, and the Rig runtime's own env mapping.
- Any new configuration key, environment variable, or exported name.

## Risks and unknowns

- **Either empty case can flip silently.** The relay must return nothing with a group present and
  no token; a daily lane must return the group *and the host* with the same env. Note that today's
  daily empty answer is two variables, not one — a change that returns only the group changes every
  token-less daily session's resolvers. Both answers are asserted against the same env object, plus
  one end-to-end trigger case so a call site passing the wrong choice is caught, not just the
  builder.
- **Emptiness is decided before the extras are applied.** A guardian or janitor lane with no token
  and no group forwards nothing today even though it has a commit SHA to add; a merged builder that
  applies extras first starts sending `KIT_COMMIT_SHA` into sessions that get no env now. The check
  already exists — the empty case that passes an extra — and it must survive unchanged.
- **Two relay create paths already share the daily builder** (steward and indexer, above). If the
  empty-choice option defaults one way, those creates change behaviour while the trigger path looks
  right. Their existing assertions are the check, and they must stay unedited.
- **The token lookup is by role name.** The relay derives `KIT_TOKEN_<ROLE>` from the work item's
  role; the daily lanes name their variable at the call site. A builder that takes a role instead of
  a token would give the same rule two spellings and would silently produce no token for a role
  whose PAT variable does not match. This is the one surface that carries a credential: a mapping
  mistake either strips the PAT from a working session or hands a session another role's PAT. The
  check is a trigger case where only a *different* role's token is set — the session must get no
  env.

## Dependencies

Task 4 landed; `roleSessionEnv` has exactly one production caller, the trigger at
`relay/dispatch.ts:1584`. Nothing else blocks this. It must not be in review alongside another MR
that rewrites the dispatcher's import surface.

## Approach

Extend the existing builder with an explicit choice of empty answer, and pass it at the relay call
site; the daily lanes keep their call shape and pass nothing new. An explicit choice, not an
inferred one, because the two answers differ only in a case no reader of a call site can see, and an
optional flag defaulted to the daily answer is exactly how the leak returns.

The builder keeps taking a token and the caller's env override, so the role-to-variable lookup
stays in the relay and every existing caller's spelling stays valid. Trimming, the host default and
extras-applied-last keep their current order, because that order is what makes the empty case and
the guardian/janitor forwards behave.

Rejected: leaving `roleSessionEnv` as a thin wrapper over the shared builder. The wrapper is the
second home a later author edits, and the spec says the deletion, not a relocation.

## Acceptance criteria

- An MR-role session triggered with its role token set receives that token as `GITLAB_TOKEN`, the
  instance host (the explicit one when set, the agency default otherwise), and `KIT_MEMORY_GROUP`
  when the group resolves — the same env it receives today.
- A relay with a resolvable memory group and no `KIT_TOKEN_<ROLE>` creates the session with no env
  payload at all, including when another role's token is set.
- A daily lane started with the same env and no token still receives `KIT_MEMORY_GROUP` and
  `GITLAB_HOST` and no `GITLAB_TOKEN`, and still gets its own extras last and trimmed.
- A daily lane with neither a token nor a resolvable group forwards nothing, even when it has an
  extra to add.
- Nothing in the relay exports `roleSessionEnv`, and no other name the production importers import
  has changed.
- `docs/checks.md` describes the create-time env rule as one builder serving the relay trigger path
  and the daily lanes.

## Proof

- `npm test`, `npm run check:types`, `npm run lint` on the branch, with the suite total beside the
  base commit's: no case removed or relaxed, and the count may only rise by the added leak-guard
  cases, each named in the MR body.
- The epic's assertion-set comparison over the relay test files (`diff` of the sorted `expect(`
  lines on base versus branch) is empty, or every difference is named as a declared delta — this is
  what proves the moved cases were not softened.
- The three env answers printed in the MR body from one run against a fixed env: token and group,
  group only through a daily lane, and group-only through the relay (`undefined`).
- The daily builders' own tests passing with their files untouched — the evidence that the call
  shape and the extras ordering did not move.
- The trigger-path assertions: the session gets its own role's PAT only, and the no-PAT-with-group
  case sends no env.
- `git grep -n roleSessionEnv` returns only plan and spec prose.

## Open decisions

None.
