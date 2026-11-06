---
title: [12] judges only a developer note newer than its own snapshot
status: "status::draft"
kind: task
parent: stale-reads-in-the-suite
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 141
split_from_mr_iid: 141
mr_iid: 144
---
**Epic:** `.slopkit/plans/epics/stale-reads-in-the-suite/plan.md` (Task A). **Spec:** `!139` item 1.

## Problem

The suite's `[12]` check hands `lastAgentNote` straight to `waitFor`, so the probe is truthy on the first poll (the implementation note always exists) and `AGENT_ANSWER_WAIT_MS` is never spent. Jobs `79927`, `79939`, `79943`, `79955`, `79990` all judge a note written before the skip dispatched the merge wake; in `79955` the real answer lands ten seconds after the check gives up.

Second half: the refusal never reaches the developer as the literal `not_human_approved` — it is a tool output object (`src/tools/core/gitlab-actions.ts:497`), so the developer paraphrases (`"Merge blocked: human::approved is missing"`). Grepping the body stays red even on a correctly waited-for answer.

## Baseline (verified on `main`)

- `src/integration/workflow-wait.ts:10` — `NoteLike` is `{ system?, author?, body? }`; no id.
- `tests/workflow.integration.ts:705` — `lastAgentNote` reads `/notes?per_page=50&sort=desc`, first `kit-<role>` note.
- `tests/workflow.integration.ts:729` — `recordDeveloperAnswer` passes it straight to `waitFor` (truthy on poll one).
- `tests/workflow.integration.ts:742` and `:750` — pass/fail and detail both grep for `not_human_approved`.
- `tests/workflow.integration.ts:589` — `mergeStep`'s `refusedAfterApproval` has its own `body.includes("not_human_approved")`.
- `src/integration/merge-gate.ts` — pure predicates with a local test file beside them.
- `src/tools/core/gitlab-actions.ts:497` — refusal is `{ merged: false, reason: "not_human_approved", detail: "approve the MR in GitLab (writes human::approved), or reach status::deploy-approved …" }`.

## Change, file by file

1. `src/integration/workflow-wait.ts` — `NoteLike` gains `id?: number`, one comment line saying a wait snapshots it so an older note cannot answer.
2. `src/integration/workflow-wait.ts` — new exported pure predicate:

   ```ts
   /** A note newer than a snapshot, or undefined when it is the one we already saw. */
   export function noteAfter<T extends NoteLike>(note: T | undefined, afterId: number): T | undefined {
     return note && (note.id ?? 0) > afterId ? note : undefined;
   }
   ```

3. `tests/workflow.integration.ts:729` `recordDeveloperAnswer` — snapshot `before` from `lastAgentNote(...)?.id ?? 0` before dispatch, probe through `noteAfter`. `waitFor`/`pollUntil` untouched. When nothing newer arrives, the existing `no kit-developer note on the MR` finding stands with detail `no kit-developer note newer than <before>`.
4. `src/integration/merge-gate.ts` — `namesHumanApprovalRefusal(body: string)`: true for `not_human_approved`, `human::approved`, or `/only a human can|approve the MR in GitLab/i`.
5. `recordDeveloperAnswer` uses it for pass/fail and detail: `refusal wording: human::approved` on a match, `newer note without refusal wording: <first 200 chars>` when a newer note exists but does not match, the "no note" finding otherwise. `mergeStep`'s `refusedAfterApproval` (`:589`) switches to the same predicate.
6. Tests:
   - `src/integration/merge-gate.test.ts` — true for the three recorded bodies (verbatim fixtures), false for `"Implemented and pushed."` and the stale-context `"Correction to my previous note…"`.
   - `src/integration/workflow-wait.test.ts` — `noteAfter` undefined for note id 10 with snapshot 12, undefined for a note with no id, returns the note at id 13.

## Acceptance

- `noteAfter` with snapshot 12 and only note 10 returns `undefined` — the probe cannot resolve early (unit test).
- `namesHumanApprovalRefusal` true for the three recorded bodies, false for the two negatives (unit test).
- `npm test` and `npm run check:types` green.
- Live half: the next `test-integration-main` reaching `[12]` passes on a waited-for note, or fails with `newer note without refusal wording: …` naming the note it judged. Not provable in this MR; say so in the description.

## Risks / not this task

- One extra `GET /notes` per skip. A developer that never notes after the wake now spends the full `AGENT_ANSWER_WAIT_MS` before the finding — intended.
- `per_page=50` could miss an answer with today's volume; note it, do not widen the page.
- The gate's own state is not this task: a human approval on a green pipeline is the unblock.
