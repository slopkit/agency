---
title: The relay's wake mechanisms each have a module you can read alone
status: "status::draft"
kind: epic
spec: janitor-wake-machinery-seams
source_mr_iid: 243
split_from_mr_iid: 243
mr_iid: 252
---
# The relay's wake mechanisms each have a module you can read alone

**Outcome:** A maintainer changing the silent-wake rule, a session's lifecycle, what a prompt tells
an agent, a session's name, or the env a session is created with edits one module and the tests
beside it. The dispatcher keeps only the decision it alone can make: preflight, then
create/prompt/trigger/skip. No wake, prompt, note, marker, log line or retry timing changes.

**Spec:** `.slopkit/specs/janitor-wake-machinery-seams/SPEC.md`.

**Delivery shape:** large · epic + five tasks · five seams inside one 1,820-line module, each
100–470 lines with its own `describe` blocks; every extraction is reviewable alone, the whole is
not one review.

## Problem and evidence

`relay/dispatch.ts` is 1,916 lines and 27 exports at `5587817`, carrying 55 commits in the ninety
days to 2026-11-20 and two production importers (`relay/server.ts`, the operator API). The
consequences, each with a receipt:

- A reviewer of the silence rule holds ~470 lines of session creation in view. The detector spans
  `SILENT_WAKE_WINDOW_MS` through `castFailureMarker` (`relay/dispatch.ts:551`–`:944`); the create,
  resume, recover and wipe paths start at `:946`.
- Two module-lifetime state holders — `notedFailureKeys` (`:493`) and `relayPool` (`:500`) — sit
  inside a file of pure helpers, with their scope argued in comments rather than in a module
  boundary.
- A second create-time env was written unnoticed. `roleSessionEnv` (`:356`) forwards
  `GITLAB_TOKEN`/`GITLAB_HOST`/`KIT_MEMORY_GROUP`, while `src/runtime/role-env.ts` is the home
  `docs/checks.md` names for that rule — and the two answer the empty case differently:
  `roleSessionEnv` returns nothing without a token (`:362`), `roleCreateEnv` still returns the
  memory group (`role-env.ts:44`–`:45`).

`docs/checks.md:81`–`:82` already sends a reader into this file for two decisions, so the map of
"where a rule lives" lands every other wake rule in the same place.

## What the epic delivers

- A **wake-silence** module: the window and poll constants, the two-read verdict, the once-only
  re-dispatch, the failure note and its at-most-once registry, the ❌ marker for a wake nothing
  delivered, and the shared stream-read pool.
- A **session-lifecycle** module: create-or-join, the steward, operator and indexer create paths,
  the role create path, resume-if-parked, the create-recovery ladder, and the wipe of one MR's
  sessions.
- A **prompts** module: the MR and note context lines, the mention prompts, and the payload that
  carries them.
- Session-name derivation with the runtime module that already parses and writes the name shape
  (`src/runtime/session.ts`), still exported from the dispatcher for its current callers.
- One create-time env rule in `src/runtime/role-env.ts` that expresses both answers the callers
  need, with the relay's copy deleted.
- A contributor can still import every name that is importable today from the address it is
  importable from today, `roleSessionEnv` aside.

## Out of scope

- Any behaviour change: no new wake, route, prompt, note, marker, log field, retry timing, or
  marker cast.
- The relay's HTTP module and its routes — `relay-handler-seams` owns those, and the two plans must
  not be in review at the same time.
- The daily roles' find → prune → prompt-or-create algorithm, its retry and its exit codes.
- New configuration keys, environment variables or exported names; nothing leaves this package.
- Who may wake what, the preflight decision, and the round-budget rules.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A silent wake is decided in one module | — | the window, the verdict, the one re-dispatch, the at-most-one failure note and the ❌ are read and tested without session creation in view, and the same wake that is silent today is silent after |
| 2 | Session lifecycle has one module | 1 | create-or-join, the steward/operator/indexer create paths, resume-if-parked, create-recovery and wipe change and are tested without the silence rule or a prompt in view |
| 3 | A wake's prompt and context are written in one module | 2 | a wording change to the MR lines, a note context or a mention prompt touches one module and one `describe`; a lifecycle change cannot collide with it |
| 4 | Session names are derived in the runtime session module only | 3 | one implementation of the name shape; a change to how a session is named lands in `src/runtime/session.ts` and the dispatcher's exports still resolve |
| 5 | Create-time env has one home | 4 | the relay's `roleSessionEnv` is gone and nothing a session receives changed: today's callers get the same env, including "nothing at all" for a relay with no token |

**Why this order.** The spec fixes most of it: the silence module takes the work item, the
transcripts reader and the clock and makes no GitLab call, so it lands first; the env move lands
last because it is the only task that deletes a public export and therefore the one worth doing on
a tree where the other four are settled. The rest of the chain is textual: tasks 2–5 each rewrite
part of the dispatcher's import surface, so two open at once conflict in the same file. Serial, one
merge at a time, is the shipping rule rather than a preference — this module is touched by nearly
every relay change.

**Ordering against `relay-handler-seams`.** The webhook server is the largest importer of
`relay/dispatch.ts`, so that refactor rewrites the call sites this epic moves. No exported name
changes, so either order works, but this epic goes first: it is planned and the handler spec is
not, and starting from a dispatcher that composes five modules is a smaller rebase for the handler
work than the reverse. If a handler MR enters review first, it finishes first and task 1 waits.

## Risks that shape the split

- **The re-dispatch crosses a seam.** `retryTriggeredWake` calls `resumeIfParked` and `triggerWork`,
  and `notifyIfWakeStaysSilent` already receives its retry as a callback. Task 1 keeps that
  callback seam: the silence module decides *when* to re-send, the caller supplies *how*. Importing
  the lifecycle back from the silence module would break the one-way rule and is not allowed.
- **State moves with its lifetime argument.** `notedFailureKeys`, `relayPool` and `resetFailureNotes`
  move together, and the at-most-one-note and single-re-dispatch tests move with them, so "once per
  wake" stays pinned by a test naming the wake discriminator.
- **The env merge can silently change the empty case.** Task 5 must give one builder two answers:
  the relay omits env entirely without a token, a daily lane still returns the memory group alone.
  A merged builder that only keeps one of those answers is a behaviour change, so the task carries
  the case that pins the relay's answer and the existing daily-env tests pin the other.
- **A temporary re-export can outlive its task.** An extraction that cannot finish its call sites in
  one review may leave one, but the next task removes it; the last task leaves none.

## Acceptance criteria

- An agent woken by a person's comment on this repo produces the same notes, the same 👀/✅ or ❌
  markers, and the same `relay:` log lines before and after the epic, in the same order for the
  same wake.
- A wake the runtime never delivered still gets exactly one failure note and one ❌, and a silent
  wake is still re-sent exactly once before the MR is told anything.
- A session created for a role receives the same env: a relay holding the role's `KIT_TOKEN_<ROLE>`
  forwards token, host and memory group; a relay with no token forwards nothing at all, not the
  memory group alone; a daily lane still forwards the memory group with no token.
- A maintainer changing what a wake tells an agent edits one module and the tests beside it, and
  that diff contains no session-creation or silence code.
- Every name importable from `relay/dispatch.ts` today is still importable from it, except
  `roleSessionEnv`.
- No new module imports `relay/dispatch.ts`, and no task leaves a re-export behind that the next
  task does not remove.

## Proof

- At each task, the full suite and the type/lint gate on that branch: `npm test`, `npm run
  check:types`, `npm run lint` — the task's MR body carries the tail of each, with the suite's
  total count unchanged from `main` before the task.
- No assertion moves weakened: the diff of `relay/dispatch.test.ts` at each task moves `describe`
  blocks and changes no `expect`. A changed `expect` is declared in the MR body as a behaviour
  delta or the task is not done.
- Import surface: `git grep -n "from \"\./dispatch"` and the two production importers still
  compile; a `node --experimental-strip-types -e` import of each moved name from
  `relay/dispatch.ts` resolves.
- One-way imports: `git grep -n "from \"\./dispatch" relay/wake-silence.ts relay/session-lifecycle.ts
  relay/prompts.ts` returns nothing at the end of task 3.
- Empty-case env, at task 5: the new `src/runtime/role-env.test.ts` case plus the relay-side case
  print the two answers side by side in the MR body — `{}`/undefined for no token, memory group for
  a daily lane.
- Behaviour parity beyond the suite: the relay test file's silence-block describes are the record
  that the wake discriminator, the once-only note and the single re-dispatch still hold; the
  webhook-level test still covers the composed path.

## Open decisions

None blocking the split. Whether the handler refactor or this epic merges first is settled above
and can be reversed by a human on this epic without changing the task list.
