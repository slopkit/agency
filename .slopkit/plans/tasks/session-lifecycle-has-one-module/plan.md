---
title: Session lifecycle has one module
status: "status::draft"
kind: task
parent: relay-wake-mechanism-seams
spec: janitor-wake-machinery-seams
source_mr_iid: 252
split_from_mr_iid: 252
mr_iid: 255
---
# Session lifecycle has one module

**Outcome:** a change to how the relay creates, joins, resumes, recovers or wipes a runtime session is
one edit in a module whose name says so, with its cases beside it, and no wake behaves differently.
**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 2 of 5. Task 1 lands first.
**Spec:** `.slopkit/specs/janitor-wake-machinery-seams/SPEC.md`, item 2.

## Problem and evidence

Session lifecycle lives in the same file as the silence rule and the prompt text. Creating or joining a
session (`relay/dispatch.ts:946`), the steward, operator-mention and indexer create paths (`:984`,
`:1048`, `:1104`), the conversation create-or-prompt flow (`:1208`), the role create path (`:1439`),
resume-if-parked (`:1456`), the create-recovery ladder (`:1477`) and the wipe of one MR's sessions
(`:1552`) are interleaved with prompt assembly and the silence watch. A change to the runtime API is one
edit in a 1,900-line file that every relay change also touches — 55 commits in the ninety days to
2026-11-20.

`docs/checks.md:81` records the conversation create-or-prompt flow in this file as the one home for that
decision, so the address a reader is sent to has to move with the code.

A detail the split has to respect: the create paths are not self-contained. They read the process
environment (the session name's date parts at `:989`, `:1109`, `:1216`, and the create-time env at
`:1035`, `:1093`, `:1170`), they build the create-time context from `wakeMarker(work)` and the
conversation ids, and the indexer path falls back to `resolveCloneFromEnv` (`:1118`). Those three
concerns belong to tasks 3, 4 and 5, so this task cannot simply lift the three create functions whole.

## In scope

- One module owning the runtime interaction for session identity: create-or-join (including the
  duplicate-name race and the join-then-prompt half), the conversation create-or-prompt flow for the
  steward, operator-mention and indexer paths, the role create path, resume-if-parked, the
  create-recovery ladder, and the wipe of one MR's sessions.
- The cases that name those behaviours move beside it, under their own `describe`, built on the fixture
  task 1 split out.
- The module reports an undelivered wake through the note poster the dispatcher hands in, so "once per
  wake" keeps its single registry in the silence module and no second set appears here.
- The session name, the create request (agent, workdir, create-time context, env), the mention prompt and
  the log suffix arrive as inputs; the module reads no process environment.
- The `docs/checks.md` row for the conversation create-or-prompt flow names the new module.

## Out of scope

- The silence verdict, the re-dispatch decision, the failure registry and the ❌. Those belong to the
  silence module and are not re-implemented here.
- The wording of any prompt or MR context line, and the shape of the create-time context: the prompt and
  the request arrive as inputs, so a wording change is task 3's diff and this module's content does not
  move with it.
- Session-name derivation (task 4) and the name parts behind it, and the create-time env builders
  (task 5). The module never calls `stewardSessionParts`, `sessionNameFor`, `stewardCreateEnv`,
  `operatorCreateEnv` or `indexerCreateEnv`.
- The trigger and its retry budget, preflight, the session-index write, the cold-start prepend, the
  operator start, and the dispatcher's create/prompt/trigger/skip routing. Those stay where they are.
- The exported names' addresses, with the one exception noted in Risks: `wipeMrSessions`.

## Risks and unknowns

- **The recovery ladder posts through a poster that owns the registry.** Today it calls
  `notifyDispatchFailure(… , { undelivered: true })`, which is the silence module's function after task 1.
  A local seen-set here, or a direct import of the silence module, fails the epic's one-implementation
  invariant. Check: `git grep -n notedFailureKeys` shows one home, the module imports no sibling, and a
  recovery that reports twice in one wake produces one note.
- **The poster also casts ❌.** Both create-timeout and recreate-failure paths pass `undelivered: true`
  today. If the seam drops that flag the note still lands and the marker silently stops; the check is the
  timeout case asserting the poster was called once *with* the undelivered request, plus the dispatcher's
  marker recorder.
- **Create-time env is a credential surface.** Moving the runtime call must not widen what a session
  receives: if the module is handed `process.env` or builds env itself, the second create-time env task 5
  exists to delete is reborn with new callers. Check: `git grep -n "process.env" relay/session-lifecycle.ts`
  is empty, the module's import list names no env builder, and the existing env cases still print the
  same objects. The failure note's token redaction stays where it is; no new log template may carry a
  token.
- **The ladder has no attempt counter.** It loops until the session leaves `creating` or the ready budget
  expires, then has three outcomes: timeout (report, do not delete), failed after a poll (delete, recreate
  once), running on the first poll (leave alone). A case that counts retries proves nothing; the three
  outcomes are what must still hold from the new file. The fourth property is scheduling: the dispatch
  returns after one create while the recovery runs, which the existing "held, not started" case asserts
  and must keep asserting.
- **The recovery needs the same request again.** Recreate calls the role create path a second time after
  deleting, so the create request arrives as something the module can ask for twice, and the name it
  recovers is the name it was given — not one it derives from the work item as it does today at `:1483`.
- **Pure log helpers are reachable from both modules.** The `create begin` and `create prompt` lines use
  `promptMeta` and the relay's log sink, which task 1 had to place already. A second copy of the
  formatter, or an import of the dispatcher for it, is the defect; one copy, byte-identical output.
- **The cases are mixed.** Several name a session's identity and the text the module prompts it with.
  Moving them whole would drag task 3's assertions into this review; splitting them at the seam is right,
  and no assertion's expected text may change. If one must, it is a declared behaviour delta in the MR
  body.
- **`wipeMrSessions` is exported with no production importer.** The spec promises every export stays
  importable at its address. Keep the module's export and a re-export from the dispatcher, with the wipe
  cases importing the module directly; if the developer finds the re-export has no caller and drops it,
  the MR body declares that as the one address change.
- **This file is edited again next.** Tasks 3–5 rewrite the same import surface on top of it; a rename
  riding along with the move makes all three harder. Move; rename nothing.

## Dependencies

Task 1 (`.slopkit/plans/tasks/a-silent-wake-decided-in-one-module/plan.md`) must merge before this work
starts — it produces the shared test fixture, the note-poster seam and the log sink this module takes.
This branch predates it, so rebase before the first edit rather than duplicating a fixture that is about
to land. If task 1's landed seam differs from what is assumed here (the poster's signature, where the log
helper sits), adapt this module to it and record the shape in the MR body; the invariant — one registry,
no silence import, no `process.env` — does not move.

Tasks 3–5 wait on this one, because they rewrite the same import surface.

## Approach

The module owns *what the runtime does*; the dispatcher still owns *what a session is created with*. It
is handed the runtime client, the session name, a create request it may ask for twice (agent, workdir,
create-time context, env), the mention prompt, the log suffix, the note poster bound to this wake, the
observability recorder, the log sink, and the injected clock, sleep and create-ready budget. The
dispatcher keeps preflight, cold start, the dispatched-at stamp, the wipe routing, the
create/prompt/trigger/skip choice and the session-index write, and binds the role's request builder for
the steward, operator and indexer mention paths.

Rejected: lifting the three create functions whole. They read `process.env` for the name parts and the
env, and both of those are tasks 4 and 5's diffs; a module that keeps reading them either imports the
dispatcher (forbidden) or owns a rule another task is about to move. Rejected: handing the module
`process.env` so the lifted builders keep working — it recreates task 5's duplicate at a new address and
lets a session's env widen without any diff that says so. Rejected: extracting only the wipe or only the
role create path; both leave the runtime-API change split across two files, which is the cost this task
removes.

If the developer finds the request assembly cannot stay behind without a second copy of something, the
assembly moves in with the name, prompt and env supplied as values — same invariant, and the MR body says
which way it went.

## Acceptance criteria

- A runtime create, resume, delete or wipe change edits the lifecycle module and the cases beside it; the
  dispatcher's preflight, trigger, cold-start and session-index decisions are where they were.
- A mention for a conversation-scoped role that finds no session creates one; one that finds a live
  session prompts it; one that finds a parked session resumes it on its home and then prompts it; one that
  finds a session still `creating` prompts nothing; and one whose prompt fails on a dead session deletes
  it and creates it once more.
- A create rejected for a duplicate name prompts the session that won it, resumes it if parked, and skips
  the prompt when that session is still `creating`.
- A create still `creating` past the ready budget is reported to the MR once and is not deleted; one that
  turns `failed` after a poll is deleted and recreated once; one that is running on the first poll is left
  alone; and in every case the dispatch returns after its first create, without waiting for the recovery.
- An undelivered wake during create or recovery reaches the MR through the poster the dispatcher supplied,
  once per wake, with the undelivered request intact, and the module holds no "already noted" state.
- A session created through the module receives exactly the env its caller built; the module reads no
  process environment, and a failure note carrying runtime error text is still redacted before it lands.
- The wipe removes the sessions whose name carries one MR's prefix and no others, and keeps the one the
  caller excepted.
- `docs/checks.md` names the new module for the conversation create-or-prompt flow, and no row points at
  the dispatcher for a rule that moved here.

## Proof

- `npm test`, `npm run check:types` and `npm run lint` on the branch; the MR body carries the tail of each,
  and the suite's total is unchanged from `main`.
- No assertion is lost or weakened. Run the epic's set comparison with the branch's new test file included
  (`git ls-tree -r --name-only main relay | grep '\.test\.ts$'` on one side, `cat relay/*.test.ts` on the
  other, `grep -o 'expect(.*' | sort | diff`); it is empty, or the MR body names each changed assertion as
  a declared behaviour delta.
- Log lines are constants: the epic's unchanged-line check over `git diff main -- relay` is empty for
  `relayLog` and `console.error` templates.
- The moved cases are named in the MR body with the file they now run from: the steward, operator and
  indexer mention routing cases, "reaches the same session for two mentions on the same MR", "gives
  another MR another operator conversation", "resumes a stopped operator session and keeps its context",
  "delegates the create race to the existing session", "skips the prompt when the raced session is still
  creating", "recreates when a prompt fails on a failed operator session", "recovers the operator create
  in the background when it stays creating", "recreates in the background when create stays creating then
  fails", "does not recreate when a creating session becomes running", "does not note the merged MR when a
  create-ready steward session times out" (its session half), and "wipes every session for the MR prefix".
  The cases that assert prompt text, create-time env or the note-refusal rule stay where they are, and the
  MR body says which case was split and why.
- Imports point one way and the module reads no ambient state: `git grep -n "from \"\./dispatch" relay/session-lifecycle.ts`
  and `git grep -n "process.env" relay/session-lifecycle.ts` both return nothing; `git grep -n notedFailureKeys`
  shows the one home task 1 left.
- `relay/server.test.ts` stays green and unchanged, and `relay/server.ts`'s import of `resolveCloneFromEnv`
  still resolves — the webhook-level path still climbs through the composed dispatcher.
- The recovery's four properties are visible in the branch's own output: the timeout case prints one poster
  call and no delete, the failed-after-a-poll case prints one delete and two creates, the running-on-first-
  poll case prints no delete, and the create returns before the recovery's task is awaited.

## Open decisions

None.
