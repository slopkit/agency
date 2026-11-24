---
title: A wake's prompt and context are written in one module
status: "status::draft"
kind: task
parent: relay-wake-mechanism-seams
spec: janitor-wake-machinery-seams
source_mr_iid: 252
split_from_mr_iid: 252
mr_iid: 258
---
# A wake's prompt and context are written in one module

**Outcome:** what a wake tells a conversation-scoped agent — the four MR lines, the note lines, the
operator MR block, the steward, indexer and operator mention prompts, and the trigger payload — is
written in `relay/prompts.ts`, so a wording change is one module and one `describe` away from the
lifecycle code, and every wake still says exactly what it says today.

**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 3 of 5.
**Spec:** `.slopkit/specs/janitor-wake-machinery-seams/SPEC.md`, user story 3 and the prompts module
in Implementation Decisions.

## Problem and evidence

Prompt assembly lives inside the file that creates, resumes and wipes sessions. On this branch:
`mentionContextLines`, `mrHeadLines`, `noteContextLines` and `operatorMrContextLines`
(`relay/dispatch.ts:225`–`:279`), `stewardMentionPrompt`, `indexerMentionPrompt` and
`operatorMentionPrompt` (`:284`–`:332`), and the payload `mrEvent`/`mrPayload` (`:372`–`:410`). Those
line numbers move when tasks 1 and 2 land; the seam is the same.

Two costs. A maintainer changing one sentence reads it between the create ladder and the wipe loop, so
a wording edit can conflict textually with a lifecycle edit in the same file. And `docs/checks.md:81`
sends every reader looking for the MR prompt lines into `relay/dispatch.ts`; after tasks 1 and 2 that
is the only row left pointing at the dispatcher for a prompt rule, which makes the file look like the
home of prompt assembly after the prompt code has left it.

The existing cases cannot see a wording change: they assert fragments ("Project: slopkit/agency",
"glab mr note -R slopkit/child 7"), so a one-word edit passes all of them. Parity for this task has to
be captured, not inferred.

## In scope

- One pure formatting module owns the text of a wake: the four MR lines, the note lines incl. the
  `Note:` fallback to the wake's message, the operator MR block (the MR lines plus the reply
  instruction with `-R` and the `(id …)` suffix), the three mention prompts, and the trigger payload.
- The payload is whole and unchanged: conversation id, project/MR/role/mode fields, namespace and
  projectPath when present, the two wake markers, `message`, `noteId` always present and `null` when no
  comment carried the wake, and `noteBody`, `author`, `mrTitle`, `mrUrl` only when the work item has
  them.
- Both producers read the text from it: the dispatcher's conversation role specs and its trigger path,
  and the operator start path's MR block.
- The module is pure: work item in, lines or payload out. No `process.env`, no clock, no runtime client,
  no observability, no import of the dispatcher or a sibling seam module.
- The cases that pin the text get their own `describe` beside the module, one per prompt it writes. The
  delivered-payload cases stay at the dispatch level as the end-to-end witness.
- `docs/checks.md` names the module for the four MR prompt lines, and no row still points at the
  dispatcher for a rule that moved here.

## Out of scope

- Any wording, line order or field change — including the blank line before the human's message, the
  `(id …)` suffix, and `Note: unknown`.
- The operator start's own text: "The human picked project id …", the Labels and Branch lines, the
  no-MR warning, and the CLI's `buildStartPrompt`. Only the MR block it shares with the operator mention
  moves.
- The create-time context each role's create carries (steward `date` and `mode: "mention"`,
  `mentionProjectId`, the per-role conversation id). It resembles the payload and is not: unifying them
  would change what a created session's context carries.
- The conversation-id expression inside the payload, even though `wakeConversationId` computes the same
  value; reaching into the silence module for it would re-couple two seams this epic separates.
- Session names and the mention conversation key (task 4), create-time env (task 5), the silence rule and
  the lifecycle module.
- The other `docs/checks.md` row, the mention create-or-prompt flow: task 2 owns it.

## Risks and unknowns

- **`noteBody` answers two questions today.** `noteContextLines` uses `work.noteBody ?? work.message`, so
  an empty-string body prints `Note: `; `mrPayload` uses truthiness, so the same wake omits `noteBody`.
  A move that "tidies" them into one predicate changes the prompt, the payload, or both. Check: a case
  with `noteBody: ""` asserts the empty Note line and a payload with no `noteBody` key.
- **`noteId: work.noteId ?? null` is a rule.** The runtime deep-merges the payload into the session
  context, so an omitted key leaves the previous wake's note id in place and a label wake marks the last
  mention's comment instead of the MR. The comment above it travels with the code; check is the existing
  per-mode case asserting `noteId: null`.
- **The operator MR block has two consumers with different tails.** The mention appends the note lines
  after it; the dashboard start appends Labels, Branch and the opening message and must never gain note
  lines. Check: the operator mention cases and the start case, all unchanged.
- **The prompt carries person-authored text.** A note body, MR title and author arrive from a webhook and
  reach an agent as instructions, so the move must not widen what an untrusted note can reach: no prompt
  gains a field it does not carry today (the indexer's prompt has no MR title lines, the start prompt has
  no note lines). Check: the parity capture plus a read of the diff for a new work-item field on any
  line list.
- **Task 2 lands first and rewrites these call sites.** This branch predates it and
  `relay/session-lifecycle.ts` does not exist on `main` today. Check: rebase after task 2 merges, then
  start; the lifecycle module already takes the mention prompt as an input, so this task changes only
  where that function value comes from. If task 2 landed finished text rather than the function, adopt
  its shape and record it in the MR body.
- **Three names leave the dispatcher.** `operatorMentionPrompt` and `stewardMentionPrompt` are exported
  there; only `relay/dispatch.test.ts` imported one of them, and `operatorMrContextLines` had no importer
  at all. No production importer is affected. A re-export left behind for a test-only name is the defect
  the epic names; check is `git grep -n "from \"./dispatch"` listing only the dispatcher's importers.

## Dependencies

Tasks 1 (`.slopkit/plans/tasks/a-silent-wake-decided-in-one-module/plan.md`) and 2
(`.slopkit/plans/tasks/session-lifecycle-has-one-module/plan.md`, !255) merge first. Neither is on `main`
when this plan was written, so wait for task 2's merge and rebase before the first edit rather than
moving the mention prompts out from under an open lifecycle review. Tasks 4 and 5 follow this one
because they rewrite the same import surface.

## Approach

The module is pure formatting named for its responsibility, and it is the only place a sentence about a
wake is written. It takes the work item — or the narrower shape the start prompt has — and returns lines
or a payload. It decides nothing, which is why its test needs no runtime client, no clock, no env, and
why a lifecycle change can no longer collide with a wording change.

The dispatcher keeps every decision and takes the text: its conversation role specs point at the
module's mention prompts, its trigger path calls the module for the payload, and the start prompt keeps
its own sentences around the shared MR block.

Rejected: leaving the mention prompts beside the create paths that use them — create-or-prompt would
stay a place where wording is decided, which is the collision this task removes. Rejected: folding the
per-role create-time contexts into the payload module — it would unify two look-alike shapes by changing
what a created session carries. Rejected: a forwarding re-export from the dispatcher for the names that
leave it — their only caller was the relay's own test, and it moves.

## Acceptance criteria

- An MR role's wake delivers the payload it delivers today: `message` is the wake text, the origin and
  expects-reply markers follow the mode, `noteId` is present and `null` for a commentless wake, and the
  optional fields appear only when the work item has them.
- A mention that prompts an existing steward, indexer or operator session carries the role's opening
  line, the MR block, the reply instruction with `-R`, and the note lines in that order, followed by a
  blank line and the human's message — exactly as today, for each of the three roles.
- A mention with no note id prints `Note id: unknown` and the wake's message; one whose note body is an
  empty string prints an empty Note line and produces a payload without `noteBody`.
- A dashboard start that picked an MR carries the same MR block and then Labels and Branch; a start with
  no MR still says it cannot reply on an MR; neither carries note lines.
- A maintainer changing a line of what a wake says edits one module and the cases beside it, and that
  diff contains no create, prompt, resume, wipe, silence-verdict or session-name line.
- A reader looking for the four MR prompt lines is sent to the module that writes them.

## Proof

- **Parity capture, before and after.** A scratch harness (not committed) drives the same wakes through
  `dispatchAgentWork` / `startOperatorSession` with the relay's mock client — human note, label
  transition, merge-time split, documenter run, steward mention prompt, indexer mention prompt, operator
  mention prompt, dashboard start with an MR — and prints every created, prompted and triggered prompt
  string and payload as sorted-key JSON. The capture on `main` and the capture on the branch are kept in
  the MR body with their empty `diff`. This is the only evidence that can see a reworded line.
- `npm test`, `npm run check:types` and `npm run lint` on the branch; the MR body carries the tail of
  each and the suite total beside `main`'s.
- The epic's assertion-set comparison: moved assertion lines appear on both sides, the start-prompt,
  payload and dispatch-level cases are unchanged, and the characterization case for the empty note body
  is listed in the MR body as an added assertion, not an altered one.
- `git grep -n "from \"./prompts" relay` lists the dispatcher and the new test only;
  `git grep -n "from \"./dispatch" relay/prompts.ts` and `git grep -nE "process\.env|Date\.now|new Date" relay/prompts.ts`
  return nothing.
- `relay/server.test.ts` is unchanged and green, and the import lines in `relay/server.ts` and
  `relay/operator-api.ts` are byte-identical.
- The MR body names the moved cases and the file they now run from ("carries the MR context and the
  chat-stack checkout note", "carries the note lines exactly once, in the mention order", "keeps the
  note lines on a wake that has no note body" → `relay/prompts.test.ts`), and says why the witnesses
  stayed ("adds MR context when prompting an existing steward day session", "prompts a live operator
  session with the mentioning MR's context", the delivered-payload cases).

## Open decisions

None.
