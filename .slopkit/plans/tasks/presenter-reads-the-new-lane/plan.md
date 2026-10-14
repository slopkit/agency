---
title: "Teach the transcript projection and the presenter the difference between a wake and a question"
status: "status::draft"
kind: task
epic: agent-wake-visibility
spec: agent-work-streaming
source_mr_iid: 57
split_from_mr_iid: 57
---
# Teach the transcript projection and the presenter the difference between a wake and a question

**Epic:** `.slopkit/plans/epics/agent-wake-visibility/plan.md` (task 2 of 2). Read it first — it
carries the planning notes, including why this is a separate tree from task 1 and why there is
probably no CLI presenter here to hook.

**Goal.** Once wakes are chat turns, the things that read them must not present machinery as a
person's question. `session_transcripts` reports the origin of a turn so the steward's digest stays
readable, and whatever presenter this repo ships renders machine-originated turns as activity.

**Source:** `.slopkit/specs/agent-work-streaming/SPEC.md`, Item 2 (presenter half) and Item 3.

## Steps

1. **Surface origin in `session_transcripts`.** `AGG_SQL` / `EXCERPTS_SQL`
   (`src/tools/core/session-transcripts.ts:35-77`) join
   `flue_conversation_streams` / `flue_conversation_stream_batches` and read
   `assistant_text_delta` / `tool_outcome` rows. Carry the origin of a turn through the projection.
   Prefer extending the existing `type: body` excerpt string — `TranscriptSession.excerpts` is
   `string[]` and the excerpt format is the only thing consumers see; add a field only if the string
   cannot express it. Do **not** widen `assertAllowed` (`session.transcripts` is steward-gated).
2. **Degrade on old rows.** Batches written before the marker exist. Capture is best-effort: a
   missing marker means human/unknown, and the query must not throw on those rows. State the
   fallback in the MR body.
3. **Cover it in `src/tools/session-transcripts.test.ts`.** Fixtures currently join on
   `assistant_text_delta` / `tool_outcome` only (see the excerpt assertions around `:314-326`). Add
   rows carrying a machine origin and assert the human/machine split in output. Keep the existing
   excerpt-shape assertions green or update them deliberately — do not silently rewrite them.
4. **Fix the presenter.** Find what actually renders the chunk stream in this repo and make
   machine-originated turns render as activity rather than as an assistant reply to a person. There
   is no production presenter in this tree today: `flue run` appears only in `README.md:18` and old
   design docs (`docs/superpowers/…`), and Flue's own `createLineEventPresenter` lives in the pinned
   dependency. If there is genuinely nothing to hook, **say so on the MR with the evidence** and
   name the deterministic check instead — a rendering helper the tests call — so "the presenters
   agree" is testable without a live UI. Do not build a CLI nobody runs.
5. **Optional, folds in here:** the evidence projection from SPEC Item 3 — "this turn produced N
   text deltas over M seconds, settled `completed`" — built from the batches this module already
   reads. Not required to close the bug; take it only if it fits without widening scope.

## Acceptance

- [ ] A machine-originated wake is distinguishable from a human note in `session_transcripts`
      output, pinned by a test in `src/tools/session-transcripts.test.ts`.
- [ ] A stream with no origin marker still queries cleanly and reports human/unknown, not an error.
- [ ] Machine-originated turns render as activity rather than as a reply to a person in the shipped
      presenter — or the absence of a CLI presenter is stated on the MR with evidence, plus the
      deterministic check named in its place.
- [ ] `npm test`, `npm run check:types`, `npm run lint` pass.

## Verify

- Unit: the projection with human rows, machine rows, and a batch row missing the marker; the
  excerpt shape assertion still holds.
- Manual: run the steward's `session_transcripts` view against a window that includes a documenter
  or wipe wake and confirm the digest reads it as machinery, not as someone asking a question.

## Risks

- **A digest that reports machinery as a person is worse than one that hides it**; the marker is
  what keeps "everything visible" from becoming noise in the steward's evidence.
- **Old rows** are the common case at merge time — the fallback must be explicit, not accidental.
