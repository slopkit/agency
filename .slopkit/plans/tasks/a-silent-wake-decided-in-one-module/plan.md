---
title: A silent wake is decided in one module
status: "status::draft"
kind: task
parent: relay-wake-mechanism-seams
spec: janitor-wake-machinery-seams
source_mr_iid: 252
split_from_mr_iid: 252
mr_iid: 257
---
# A silent wake is decided in one module

**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 1 of 5. Read it first; this plan adds only what the task needs to start.
**Spec:** `.slopkit/specs/janitor-wake-machinery-seams/SPEC.md`.

## Problem and evidence

`relay/dispatch.ts` decides whether a wake stayed silent — the window and poll constants, the two-read
verdict, the once-only re-dispatch, the failure note and the ❌ — from `SILENT_WAKE_WINDOW_MS`
(`relay/dispatch.ts:551`) through `castFailureMarker` (`:944`). The create, resume, recover and wipe
paths start at `:946`, in the same file. A maintainer changing the silence rule reads ~470 unrelated
lines beside it, and the two module-lifetime state holders — the failure-note registry (`:493`) and
the shared Flue read pool (`:500`) — are declared in a file that is otherwise pure helpers, with
their scope argued in comments rather than in a module boundary.

The rule also has no `describe` of its own: about thirty cases sit inside
`describe("dispatchAgentWork")` beside preflight, trigger-retry and payload cases, sharing one
`mockClient`, one `work` fixture and a `beforeEach(resetFailureNotes)`.

## In scope

- One module owning the window and poll constants, the two-read verdict, the once-only re-dispatch,
the failure note with its at-most-once registry and `resetFailureNotes`, the ❌ for a wake nothing
delivered, and the shared stream-read pool — with the comments that argue their lifetime.
- The cases that name those behaviours move beside it under their own `describe`, driven through the
module's options object rather than the whole dispatch dependency set.
- The dispatcher calls the module across the seams the epic fixes: the retry stays a callback (the
module decides *when* to re-send, the caller supplies *how*), and the session name, note poster,
clock and transcripts reader arrive as inputs.

## Out of scope

- Any change to a window, a poll interval, a re-dispatch count, a note's text, a marker cast or a log
line.
- Session creation, resume, create recovery, the wipe, prompts, session names and create-time env.
Those are tasks 2–5.
- A new exported name for a rule only the dispatcher reads.

## Risks and unknowns

- **The at-most-once note is reached from three places.** The dispatcher's throw path, the create-ready
  timeout, and the create-recovery ladder all post through `notifyDispatchFailure` today, and the ladder
  belongs to the lifecycle work. Letting a second module keep its own "already noted" set is exactly the
  defect the epic removes, so the poster is handed to the lifecycle side as a callback. The check:
  `git grep -n notedFailureKeys` names one home at the end of the task.
- **The read pool moves.** `transcriptReaderFromEnv` is the only moved name with a production caller
  outside the dispatcher (`relay/server.ts:1267`). Either the adapter stays on top of the moved pool,
  so that import line is untouched, or it moves too and that one import moves in the same change. A
  forwarding re-export with no caller is not acceptable.
- **The test split can drop a case without anyone noticing.** The check is the assertion-set diff in the
  epic's Proof section, empty apart from deltas the MR body declares.
- **The fixture split is load-bearing for tasks 2–5.** A shared fixture that still installs relay-wide
  state leaves each later module testable only through the dispatcher. The check: each moved `describe`
  builds only the options its module reads.

## Dependencies

None — this is the first task. Tasks 2–5 wait on it, because the shared test fixture this task produces
is what their per-module test files use.

## Approach

The module takes an explicit options object holding only the fields it reads — work item, clock, sleep,
transcripts reader, session name, note poster, retry, marker cast — and records observability through a
handle it is given rather than the relay-wide singleton. The dispatcher keeps the one decision it alone
makes: skip, create, prompt or trigger, and then hand the accepted wake to the silence watch.

Rejected: moving only the constants and leaving the verdict in place. The cost the epic names is a
reviewer holding session creation in view, and that does not change.

## Acceptance criteria

- The silence verdict, the once-only re-dispatch, the failure note and the ❌ can be read and tested
  without session creation, a prompt or a wipe in view.
- Every wake that is silent today is still silent: one note after the window, one re-dispatch measured
  from the retry, and the MR noted once when both attempts are silent.
- A wake the relay could not deliver at all gets exactly one note and exactly one ❌; a relay with no
  note sink still casts the ❌ and writes no note.
- A session still working at the deadline is not noted.
- No module imports the dispatcher; whatever the module needs from it arrives as an input.
- No window, poll interval, retry timing, note text or log template differs from `main`.

## Proof

- `npm test`, `npm run check:types` and `npm run lint` on the branch, with the suite's total count
  unchanged from `main`.
- The assertion-set comparison from the epic's Proof section is empty, or the MR body names each changed
  assertion as a declared behaviour delta.
- The log-template comparison is empty: every added `relayLog`/`console.error` template exists verbatim
  on `main`.
- The MR body names the moved silence cases and the file they now run from, so a reader can see the
  five parity cases the epic lists ran from the module.

## Open decisions

None.
