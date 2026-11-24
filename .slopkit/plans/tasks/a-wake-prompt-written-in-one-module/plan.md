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

**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 3 of 5. Tasks 1 and 2 landed
first.

## Problem and evidence

What a wake tells an agent is assembled across the same file that creates and wipes sessions: the MR
context lines (`relay/dispatch.ts:236`), the note context lines (`:251`), the mention context lines
(`:225`), the operator MR context (`:262`), the steward, indexer and operator mention prompts (`:284`,
`:299`, `:315`), and the payload that carries them (`:372`–`:462`).

`docs/checks.md` already records the four MR prompt lines as a decision that must not be copied and
points the reader at this file. A maintainer changing a sentence reads it beside the create and wipe
paths, and a wording change can conflict textually with a lifecycle change.

## In scope

- One module owning the MR and note context lines, the mention context lines, the three mention prompts,
and the payload that carries them, with no branching added: the same wake yields the same text.
- The cases that pin the wording and the payload shape move beside it under their own `describe`.
- Both callers take their prompt text from this module; the lifecycle module keeps taking the finished
prompt as an input.
- The `docs/checks.md` row for the four MR prompt lines names the new module.

## Out of scope

- Branching or wording changes: no new sentence, no reordered line, no new payload field.
- Session lifecycle, the silence verdict, session names and create-time env.
- The operator start's own prompt, which stays beside the create-or-prompt choice it serves.

## Risks and unknowns

- **The context lines are computed from the work item and read dates.** A move that changes the clock
  source changes what a prompt says; the check is that the time-order cases produce identical text, and
  that the injected clock is what reaches the formatter.
- **The payload carries both text and metadata.** Splitting the text out while threading the payload
  through the lifecycle module can lose a field. The check is the existing payload cases moving whole,
  not rewritten.
- **`relay/server.test.ts` asserts prompt content at the webhook level.** It must stay green and
  unchanged; a diff there means the text moved differently than the module claims.

## Dependencies

Task 2 (`.slopkit/plans/tasks/session-lifecycle-has-one-module/plan.md`), which routes the finished
prompt into the lifecycle module as an input. Tasks 4 and 5 wait on this one.

## Approach

The module is pure formatting: it takes the work item, the role and the resolved context and returns
lines or a prompt. Nothing in it creates, resumes, waits or decides, so its test needs no runtime client
at all.

Rejected: keeping the mention prompts beside the create paths that use them. Create-or-prompt would then
stay a place where wording is decided, which is the collision this task removes.

## Acceptance criteria

- A wording change to an MR context line, a note context or a mention prompt touches one module and one
  `describe`, and that diff contains no create, resume, wipe or silence-verdict line.
- A wake of each kind produces the same prompt text and the same payload as before: MR, note, steward
  mention, indexer mention, operator mention.
- Prompt text is unchanged byte for byte, including line order and the date the mention prompts carry.
- `docs/checks.md` names the module that owns the MR prompt lines; no row points at the dispatcher for a
  rule that moved here.

## Proof

- `npm test`, `npm run check:types` and `npm run lint` on the branch, suite total unchanged from `main`.
- The assertion-set comparison from the epic's Proof section is empty, or the MR body declares each
  changed assertion as a behaviour delta.
- `relay/server.test.ts` unchanged and green.
- The MR body carries the moved prompt cases' names and the file they now run from.

## Open decisions

None.
