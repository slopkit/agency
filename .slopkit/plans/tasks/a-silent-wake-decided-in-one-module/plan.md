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

**Outcome:** the silence rule — the window and poll interval, the two-read verdict, the once-only
re-dispatch, the at-most-one failure note with its registry, the ❌ for a wake nothing delivered, and
the process-wide stream read pool — is one module with its own tests beside it, so a change to that
rule is reviewed in a diff that contains no create, prompt, resume or wipe. No wake behaves
differently.
**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 1 of 5. Read it first; this
plan adds only what the task needs to start.
**Spec:** `.slopkit/specs/janitor-wake-machinery-seams/SPEC.md`.

## Problem and evidence

`relay/dispatch.ts` decides whether a wake stayed silent from `SILENT_WAKE_WINDOW_MS`
(`relay/dispatch.ts:551`) through `castFailureMarker` (`:944`) — 394 lines — and the create, resume,
recover and wipe paths start at `:946` in the same 1,924-line file. The file carries 55 commits in
the ninety days to 2026-11-20, so the reader who has to hold creation in view is not a rare visitor.

The cases are no better separated than the code. 28 of the 63 cases in `describe("dispatchAgentWork")`
are silence or failure-note cases, run from one `mockClient`, one `work` fixture and a
`resetFailureNotes()` call repeated in each of those 28 cases. A reader of the rule scrolls past
preflight, trigger-retry and payload cases to find the next one.

Two module-lifetime values argue their own scope in prose: the failure-note registry
(`:493`) and the relay's read pool (`:500`), in a file that is otherwise pure helpers. Their lifetime
is a decision recorded in a comment rather than in a boundary, and the pool's companion comment in
`relay/event-log.ts` explains the relay's second pool by pointing at `dispatch.ts`'s private
`relayPool` — which is the same decision, split across two files, with one home missing.

## In scope

- One module owns the silence window and poll interval, the two-read verdict, the once-only
  re-dispatch *decision*, the at-most-one failure note with its registry and its reset hook, the ❌
  for a wake nothing delivered, and the process-wide stream read pool, with the lifetime argument
  next to the state it explains.
- "Once per wake" stays one gate for both reports. The note and the ❌ are reached from the
  dispatcher's throw path, the create-ready timeout and the create-recovery ladder, and all three
  keep taking that one gate.
- The cases whose subject is one of those behaviours move beside the module and run through its
  options object, without the relay-wide client, the shared `work` fixture or an ambient env.
- The dispatcher keeps skip / create / prompt / trigger and hands the rule what it reads: the work
  item, the clock, sleep, the transcripts reader, the session name, the note poster, the ❌ cast, the
  retry as a callback, and the log sink.
- Addresses: every name the webhook server and the operator API import today keeps its address. A
  helper only the relay's own tests reach may move with the module; no forwarding re-export is left
  behind with no caller.

## Out of scope

- Any change to a window value, a poll interval, a retry count or timing, a note's text, a marker, a
  log template or its field order, or an exit path. This is a move.
- What a re-send *does*. Resume-if-parked, prompt, trigger and the 409 fallback stay where they are
  and are handed in as the retry callback; task 2 moves the body.
- Session creation, resume, create recovery, the wipe, prompts, session names, create-time env —
  tasks 2 to 5.
- The note's sentence and the "this wake owes the MR a note" rules. They already live in
  `src/relay/wake-delivery.ts`, shared with the nightly report's reader, and stay there.
- `docs/checks.md`. No row in its one-home table names the silence rule; the two rows that move are
  tasks 2 and 3, so this task does not edit that table. A diff that touches it is a red flag.
- A new exported name, label, route or configuration key.

## Risks and unknowns

- **Three of the five parity cases reach the note through a thrown dispatch.** They drive a failing
  trigger and carry the dispatcher's own `.rejects.toThrow(...)` assertion beside the note
  assertions. Re-driving them through the module's seam drops those lines, which the epic's
  assertion-set gate reports. Check: the assertion multiset diff is pasted in the MR body and every
  changed line is named with the behaviour it still covers. The wiring is proven separately and
  without editing: `relay/server.test.ts` keeps "posts the failure note when a dispatch throws" and
  "posts the failure note when an accepted wake stays silent" unchanged.
- **Two independence rules must not collapse into one.** No transcripts reader means the detector
  never runs; no note sink means an undelivered wake is still marked ❌. A single "notifications
  configured" guard satisfies the first and breaks the second. Check: "does not start the silence
  check without a reader" and "casts ❌ even when no failure note sink is configured" both survive,
  and no case exists where a reader without a note sink produces a watch.
- **A wake already noted must not be watched.** The registry is consulted before the first window,
  which is what stops a wake whose dispatch already posted from spending two more windows in the
  background. Dropping that early check leaves every assertion green and doubles the work per failed
  wake. Check: the early check survives, and "still posts at most one note for a single wake" keeps
  asserting the scheduled check posts nothing.
- **The registry is process state, and the split changes who resets it.** The reset hook moves with
  the registry, and every case in the new file that expects a note starts from a clear registry.
  Check: the new file runs green on its own (`npx vitest run relay/wake-silence.test.ts`) and again
  inside the whole suite, in both orders.
- **There are two log channels today.** A failed background check writes to stderr with a `relay:`
  prefix; every other silence line is a `relay:` line on stdout, which the dashboard's tee reads.
  Flattening both onto one sink moves a line to a different stream — invisible to the template diff,
  visible to a reader of the relay's output. Check: the failed-check line still goes to stderr with
  its template unchanged.
- **The pool's other home.** Moving the pool makes the `relay/event-log.ts` sentence point at a file
  that no longer holds it, and that sentence is the only record of why the relay runs two pools. The
  move either rewrites that sentence or the plan is not finished. Check: `git grep -n relayPool` at
  the end names the pool in one place and the argument for two pools in the other.
- **The session name is read from `process.env` at the current call site.** The module must take the
  name as an input; if it reads the environment itself, task 4 cannot move the derivation without
  reopening this module.
- **Concurrent review.** `relay-handler-seams` rewrites the same import surface and must not be in
  review at the same time as this task.
- **The fixture split is load-bearing for tasks 2–5.** A new test file that still builds the whole
  dispatch dependency set to exercise silence leaves each later module testable only through the
  dispatcher. Check: the moved `describe` constructs only the options its module reads.

## Dependencies

None upstream — this is the first task, and it can start immediately. Tasks 2–5 wait on it because
the per-module test shape this task produces is what their files use. `relay-handler-seams` must not
be in review at the same time; if a handler MR enters review first, it finishes first and this task
waits.

## Approach

The silence rule becomes its own module with its test file beside it. It answers two questions for
the dispatcher and shares one gate behind both: *watch this accepted wake and tell the MR only if it
stayed quiet through the window and one re-send*, and *report this wake as undelivered, with the ❌*.
Everything it reads arrives in an options object — the work item, the clock, sleep, the transcripts
reader, the session name, the note poster, the ❌ cast, the retry callback and the log sink — so
nothing it needs is imported from the dispatcher, and the two independence rules above stay two
distinct conditionals rather than one.

The retry stays a callback because the re-send is lifecycle's (*how*), while the module owns *when*:
after one silent window, at most once per wake, with the second window stamped when the re-send
starts. That split is what lets task 2 move the re-send body and task 4 move the name without
touching this module again.

The stream-read pool moves with the module, and the env-reading adapter stays in the dispatcher on
top of it, which is what keeps `relay/server.ts`'s import line untouched. Moving the adapter too is
allowable only with that import in the same change; a re-export with no caller is not.

Rejected: moving the constants and leaving the verdict in place. The reviewed line count barely
moves and a reviewer still holds creation in view, which is the cost the epic names. Also rejected:
letting the module read `process.env` or fetch its own session name — that reopens the seam tasks 2
and 4 depend on.

## Acceptance criteria

- A maintainer reading the silence module sees the window, the verdict, the re-send rule, the note
  and the ❌ with no create, prompt, resume or wipe call in the file.
- A wake the runtime accepted that shows no reply inside the window is re-sent once, and the MR is
  told only if the re-send is silent too; the second window starts when the re-send starts.
- A session still working at the deadline, a visible reply, a failed stream read and a failed
  session read each leave the MR un-noted.
- Two different wakes on one MR each get their own note and their own ❌; one wake reached through
  two paths gets one note and one ❌.
- A wake the relay could not deliver is noted once and marked ❌ once; with no note sink configured
  it is still marked ❌ and nothing is written.
- A relay with no transcripts reader never starts a watch, and writes no note.
- A reader comparing any wake's notes, ❌ casts and `relay:` lines before and after finds the same
  content in the same order — proven through the webhook, not by inspection.
- No module imports the dispatcher; the webhook server's and the operator API's imports resolve; no
  re-export survives without a caller.

## Proof

- `npm test`: the suite's total count unchanged from `main`. Both counts go in the MR body.
- `npx vitest run relay/wake-silence.test.ts`: the module's suite green without the rest of the suite.
- `npm run check:types` and `npm run lint` green on the branch.
- The five parity cases the epic names ("gives each distinct wake its own failure note", "still posts
  at most one note for a single wake", "measures the retry's window from the retry, not the first
  dispatch", "notes the MR once when the wake is silent on both attempts", "casts ❌ even when no
  failure note sink is configured") are named in the MR body with the file they now run from.
- The epic's assertion multiset diff, pasted: empty, or every changed line named as a moved driver
  with the behaviour it still asserts.
- The epic's log-template diff, pasted and empty.
- `git diff main -- relay/server.test.ts` empty, with the two composed failure-note cases named.
- `git grep -n notedFailureKeys` names one definition, in the module; `git grep -n "from \"\./dispatch"`
  lists only the dispatcher's own importers; `git grep -n relayPool` keeps the pool and the argument
  for two pools in one readable pair.

## Open decisions

None.
