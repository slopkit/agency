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
100–470 lines with its own tests; every extraction is reviewable alone, the whole is not one review.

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
- `docs/checks.md:81`–`:82` already sends a reader into this file for two decisions, so the map of
  "where a rule lives" lands every other wake rule in the same place. Both of those rules move in
  this epic, so the table is part of the delivery, not a follow-up.
- The silence rule has no `describe` of its own. Around thirty cases sit inside
  `describe("dispatchAgentWork")` beside preflight, trigger retry and payload cases, sharing one
  `mockClient`, one `work` fixture and a `beforeEach(resetFailureNotes)`. "The tests move with the
  module" is therefore work in every task, not a rename.

## What the epic delivers

- A **wake-silence** module: the window and poll constants, the two-read verdict, the once-only
  re-dispatch, the failure note and its at-most-once registry, the ❌ for a wake nothing delivered,
  and the shared stream-read pool.
- A **session-lifecycle** module: create-or-join, the steward, operator-mention and indexer create
  paths, the role create path, resume-if-parked, the create-recovery ladder, and the wipe of one
  MR's sessions.
- A **prompts** module: the MR and note context lines, the mention prompts, and the payload that
  carries them.
- Session-name derivation in the runtime module that already parses and writes the name shape
  (`src/runtime/session.ts`), so a name can only change in the file its reader shares.
- One create-time env builder in `src/runtime/role-env.ts` that expresses both answers its callers
  need, with the relay's copy deleted.
- `docs/checks.md`'s one-home table naming the new homes for the MR prompt lines and the mention
  create-or-prompt flow, and the session-name row true of the derivation as well as the shape.

Four invariants hold at the end of every task, not only the last:

- **Imports point one way.** The dispatcher imports each module; no module imports the dispatcher.
  A module that needs something the dispatcher knows (the session name, the note poster, the
  retry) receives it as an input.
- **The injected contract keeps its shape.** `DispatchDeps` keeps its name and fields, including
  the clock, sleep, create-ready timeouts, silence window, transcripts reader, scheduler and marker
  cast. Each module takes an explicit options object holding only the fields it reads, and records
  observability through a handle it is given rather than the relay-wide singleton, so a test can
  drive one module without installing relay state.
- **One implementation of "once per wake".** The failure note's registry and the ❌ marker share
  one gate, reached from the dispatcher's throw path, the create-ready timeout and the recovery
  ladder. A second registry anywhere is the defect this epic removes.
- **A log line is a constant.** Every `relayLog` and `console.error` template moves byte-identical,
  including the field order behind it.

## Out of scope

- Any behaviour change: no new wake, route, prompt, note, marker, log field, retry timing, or
  marker cast.
- The relay's HTTP module and its routes — `relay-handler-seams` owns those, and the two plans must
  not be in review at the same time.
- The daily roles' find → prune → prompt-or-create algorithm, its retry and its exit codes.
- The operator start (`startOperatorSession`, its prompt and CLI, `defaultConversationId`,
  `operatorChatStackUrl`): a second entry point into the same create-or-prompt choice, and it stays
  beside that choice.
- The trigger and its retry budget, preflight, the session-index write, and the shape of the log
  lines. These are the dispatcher's own decisions.
- New configuration keys, environment variables or exported names; nothing leaves this package.
- Who may wake what, the preflight decision, and the round-budget rules.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A silent wake is decided in one module | — | the window, the verdict, the one re-dispatch, the at-most-one failure note and the ❌ are read and tested without session creation in view, and the same wake that is silent today is silent after |
| 2 | Session lifecycle has one module | 1 | create-or-join, the steward/operator-mention/indexer create paths, resume-if-parked, create-recovery and the wipe change and are tested without the silence rule or a prompt in view |
| 3 | A wake's prompt and context are written in one module | 2 | a wording change to the MR lines, a note context or a mention prompt touches one module and one `describe`; a lifecycle change cannot collide with it |
| 4 | A session is named in the runtime session module only | 3 | one derivation beside the parser: a change to how a session is named lands in `src/runtime/session.ts`, and every name the dispatcher produces parses back to the same project, MR and role |
| 5 | Create-time env has one home | 4 | the relay's `roleSessionEnv` is gone and nothing a session receives changed: today's callers get the same env, including "nothing at all" for a relay with no token |

Task boundaries, so two tasks cannot quietly own the same rule:

- **Task 1** owns the silence verdict, the re-dispatch trigger, the at-most-once note, the ❌, the
  window constants and the read pool. It receives the session name, the note poster and the retry
  as inputs. It does not create, prompt, resume or wipe.
- **Task 2** owns create/join, the three conversation create paths, the role create path,
  resume-if-parked, create recovery and the wipe. It reports an undelivered wake through the note
  poster the dispatcher hands it, so the registry stays in one place. It does not format a prompt,
  derive a name, or decide silence. One declared correction rides with it: recovery recreates the
  role whose create it recovered, so an indexer create that turns `failed` no longer recreates a
  steward day session under the wrong name, context and env.
- **Task 3** owns the MR and note context lines, the mention prompts and the payload that carries
  them. It decides no branching: the same wake yields the same text.
- **Task 4** owns the derivation — the steward date parts, the mention key, and the steward,
  operator, indexer, MR and push names — beside the parser. It adds no new name shape.
- **Task 5** owns the single env builder and the relay's call site, deletes `roleSessionEnv`, and
  pins the empty case.

**Why this order.** The spec fixes most of it: the silence module takes the work item, the
transcripts reader and the clock and makes no GitLab call, so it lands first. It also lands first
because it is the task that splits the flat test harness, and every later task needs the shared
fixture that split produces. The rest of the chain is textual: tasks 2–5 each rewrite part of the
dispatcher's import surface, so two open at once conflict in the same file. Serial, one merge at a
time, is the shipping rule rather than a preference — this module is touched by nearly every relay
change.

**Ordering against `relay-handler-seams`.** The webhook server is the largest importer of
`relay/dispatch.ts`, so that refactor rewrites the call sites this epic moves. No exported name
changes for it, so either order works, but this epic goes first: it is planned and the handler spec
is not, and starting from a dispatcher that composes five modules is a smaller rebase for the
handler work than the reverse. If a handler MR enters review first, it finishes first and task 1
waits.

## Risks that shape the split

- **The failure note is reached from two seams.** The throw path in the dispatch, the create-ready
  timeout and the recovery ladder all post through `notifyDispatchFailure` today, and the ladder
  lives in the lifecycle module while the registry belongs to the silence module. The dispatcher
  wires the poster into the lifecycle module as a callback — the same shape the spec already
  prescribes for the retry — so neither module imports the other and the registry keeps one home.
  A task that lets the lifecycle import the silence module, or grows its own "already noted" set,
  fails the epic's point.
- **The session name is read inside both new modules.** The silence watch needs the name it is
  watching and the recovery ladder needs the name it is recovering. Both take it as an input from
  the dispatcher, so task 4 can move the derivation afterwards without reopening either module and
  without a temporary import back into the dispatcher.
- **The re-dispatch crosses a seam.** `retryTriggeredWake` calls `resumeIfParked` and `triggerWork`,
  and `notifyIfWakeStaysSilent` already receives its retry as a callback. Task 1 keeps that
  callback seam: the silence module decides *when* to re-send, the caller supplies *how*.
- **State moves with its lifetime argument.** `notedFailureKeys` and the read pool move with the
  comments that argue their scope, and `resetFailureNotes` with the registry. The at-most-one-note,
  the once-only re-dispatch and the ❌-without-a-note-sink cases move with them, so "once per wake"
  stays pinned by a test naming the wake discriminator.
- **The env merge can silently change the empty case.** Task 5 must give one builder two answers:
  the relay omits env entirely without a token, a daily lane still returns the memory group alone.
  The relay-side case must set `KIT_MEMORY_GROUP` while withholding the token and still expect
  nothing — the current dispatch case has no memory group in the env, so it would pass a merge that
  leaks the group. Flip that one case and the merge is caught.
- **The test split must not weaken anything.** One flat `describe` with shared fixtures splits into
  per-module files plus a shared fixture helper; the assertion set is compared as a set, not by
  eyeballing a move. An assertion that has to change is declared as a behaviour delta or the task is
  not done.
- **The import surface is narrower than "every export".** Only one moved name has a production
  caller outside the dispatcher: `transcriptReaderFromEnv`, in the webhook server. It is settled
  here: the pool's module-lifetime state moves, and the env-reading adapter may stay in the
  dispatcher on top of it, so the server's import line survives; if the task moves both instead, it
  updates that one import in the same change. What must not remain is a forwarding re-export with
  no caller.
- **A temporary re-export can outlive its task.** An extraction that cannot finish its call sites in
  one review may leave one, but the next task removes it; the last task leaves none.
- **Concurrent edits are the norm here.** Short increments, one merge at a time, and no whole-file
  move that also renames something: a rename on top of a 1,900-line move is the slowest possible
  review.

## Acceptance criteria

- An agent woken by a comment, a label transition, a merge-time split or a documenter run produces
  the same session, notes, 👀/✅ or ❌ markers and `relay:` log lines, in the same order, as before
  the epic.
- A wake the runtime accepted but nothing answered still gets exactly one failure note after the
  window and exactly one re-dispatch, measured from the retry; a session still working at the
  deadline is not noted.
- A wake the relay could not deliver at all gets exactly one note and exactly one ❌, and a relay
  with no note sink still casts the ❌ and writes no note.
- A session created for an MR role receives the same env: with a role token, token, host and memory
  group; without a token but with a memory group present, nothing at all; a daily lane without a
  token still receives the memory group.
- A maintainer changing what a wake tells an agent edits one module and the tests beside it, and
  that diff contains no create, resume, wipe or silence-verdict line.
- A maintainer changing the runtime create call edits the lifecycle module alone; the dispatcher's
  preflight, trigger and session-index decisions are where they were.
- A session-name change lands in the runtime session module, and every name the dispatcher produces
  parses back to the project, MR (or `push`) and role it was built from.
- `docs/checks.md` names the module that owns the MR prompt lines and the mention
  create-or-prompt flow; no row points at the dispatcher for a rule that moved.
- Every name the two production importers import today still resolves after the epic, with the one
  exception the spec names: `roleSessionEnv` is gone. The stream reader is the only production name
  whose address may change, updated in the task that moves it; the relay's test call sites move with
  their module. No moved helper is re-exported without a caller, and no new module imports the
  dispatcher.
- No new label, route, prompt sentence, marker cast, retry timing or configuration key exists after
  the epic. A reviewer reading the whole diff finds moves and one deletion.

## Proof

- At each task, the full suite and the type/lint gate on that branch: `npm test`, `npm run
  check:types`, `npm run lint`. The task's MR body carries the tail of each, with the suite's total
  count unchanged from `main` before the task.
- No assertion moves weakened. Compare the set of assertion lines on `main` with the set on the
  branch, across every relay test file:
  `diff <(git ls-tree -r --name-only main relay | grep '\.test\.ts$' | xargs -I{} git show main:{} | grep -o 'expect(.*' | sort) <(cat relay/*.test.ts | grep -o 'expect(.*' | sort)`
  is empty, or the task body names each changed assertion as a declared behaviour delta.
- Log lines are constants. Every added log template in the diff exists verbatim on `main`:
  `diff <(git diff main -- relay | grep '^-' | grep -E 'relayLog|console\.error' | sed 's/^-//' | sort) <(git diff main -- relay | grep '^+' | grep -E 'relayLog|console\.error' | sed 's/^+//' | sort)`
  is empty at every task.
- Import surface: the type/lint gate compiles both production importers, and the webhook-level test
  (`relay/server.test.ts`) stays green and unchanged. `git grep -n "from \"\./dispatch"` lists only
  the dispatcher's own importers.
- One-way imports: `git grep -n "from \"\./dispatch" relay/wake-silence.ts relay/session-lifecycle.ts
  relay/prompts.ts` returns nothing from the end of task 3, and no module imports a sibling module
  to reach the dispatcher's state.
- Silence parity beyond the suite: the moved cases are named in the task body — "gives each
  distinct wake its own failure note", "still posts at most one note for a single wake", "measures
  the retry's window from the retry, not the first dispatch", "notes the MR once when the wake is
  silent on both attempts", "casts ❌ even when no failure note sink is configured" — and they run
  from the silence module's file.
- Empty-case env, at task 5: the relay-side case with `KIT_MEMORY_GROUP` set and no token prints
  `undefined`, the daily-lane case with the same env prints the memory group, and the token case
  prints token, host and group. All three appear in the MR body.
- Name parity, at task 4: a case in `src/runtime/session.test.ts` builds each name the dispatcher
  produces (MR, push, steward day, operator conversation, indexer conversation) and asserts
  `parseAgencySessionName` returns the same project, slot and role. The existing name cases in the
  relay test move to the runtime test; none is deleted.
- The epic's own review: each task's diff is read once for "is this a move", and the final task's
  body records the dispatcher's remaining line count and export list beside `main`'s, so the claim
  that five mechanisms left is checkable.

## Open decisions

None blocking the split. The order against `relay-handler-seams` is settled above and a human may
reverse it on this epic without changing the task list. Where the stream-read adapter sits is
settled in the risks: the pool's state moves, and the dispatcher may keep the env-reading adapter
on top of it.
