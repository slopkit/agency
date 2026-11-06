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

Second half: the refusal never reaches the developer as the literal `not_human_approved` — it is a tool output object (`src/tools/core/gitlab-actions.ts:503-506`), so the developer paraphrases (`"Merge blocked: human::approved is missing"`). Grepping the body stays red even on a correctly waited-for answer.

## Baseline (re-read on this branch at `3e6519c`)

- `src/integration/workflow-wait.ts:10` — `NoteLike` is `{ system?, author?, body? }`; no id. Module is I/O-free by its own header comment.
- `tests/workflow.integration.ts:704` — `lastAgentNote` reads `/notes?per_page=50&sort=desc`, first `kit-<role>` note; already returns `NoteLike | undefined`.
- `tests/workflow.integration.ts:729` — `recordDeveloperAnswer` passes straight to `waitFor` (truthy on poll one). Only caller is the skip branch at `:568`.
- `tests/workflow.integration.ts:742-746` — one `record` call whose pass/fail and detail both grep for `not_human_approved`.
- `tests/workflow.integration.ts:589` — `mergeStep`'s `refusedAfterApproval` has its own `body?.includes("not_human_approved")` on a possibly-`undefined` note.
- `src/integration/merge-gate.ts` — pure predicates (`mergeGateBlockers`, `hasHumanApprover`, `mergeRoute`, `describeBlockers`) with `merge-gate.test.ts` beside them.
- `src/tools/core/gitlab-actions.ts:503-506` — refusal is `{ merged: false, reason: "not_human_approved", detail: "approve the MR in GitLab (writes human::approved), or reach status::deploy-approved …" }`. The detail wording is the only wording a developer can plausibly echo.
- `src/integration/workflow-wait.test.ts` already has `pollUntil` timeout/last-error cases; new `noteAfter` cases go beside them.

## Change, file by file

1. `src/integration/workflow-wait.ts` — `NoteLike` gains `id?: number`, one comment line saying a wait snapshots it so an older note cannot answer.
2. `src/integration/workflow-wait.ts` — new exported pure predicate:

   ```ts
   /** A note newer than a snapshot, or undefined when it is the one we already saw. */
   export function noteAfter<T extends NoteLike>(note: T | undefined, afterId: number): T | undefined {
     // `?? 0`, not `?? afterId`: a note with no id never counts as newer.
     return note && (note.id ?? 0) > afterId ? note : undefined;
   }
   ```

3. `tests/workflow.integration.ts:729` `recordDeveloperAnswer` — snapshot `before` from
   `lastAgentNote(...)?.id ?? 0` at the top of the function, then poll for something newer. The
   snapshot belongs inside this function, not passed in from the call site (`:568`). Probe through
   `noteAfter`. `waitFor`/`pollUntil` untouched. Shape:

   ```ts
   const before = (await lastAgentNote(projectId, mrIid, "developer"))?.id ?? 0;
   const note = await waitFor(
     `kit-developer's answer on !${mrIid} (after note ${before})`,
     async () => noteAfter(await lastAgentNote(projectId, mrIid, "developer"), before),
     AGENT_ANSWER_WAIT_MS,
   ).catch(() => undefined);
   ```

   Branch order in the body, one `record` call in each:
   - no `note` → existing finding, detail `no kit-developer note newer than <before>`.
   - `namesHumanApprovalRefusal(note.body)` → pass, detail `refusal wording: <the matched token>`.
   - otherwise → fail, detail `newer note without refusal wording: <first 200 chars>`.

   **Snapshot timing caveat.** `recordDeveloperAnswer` is called after `recordSkip`, so the skip
   event is already on the relay. Reading the snapshot there is still correct — the earlier
   read is the *oldest* the snapshot can be, so an answer written between skip and snapshot is
   judged, not missed, and the probe can only under-wait if a developer notes in that
   millisecond gap. Do not move the snapshot earlier into `mergeStep`: it would need the skip to
   be predictable, and a note that lands before the skip exists is not an answer to it. The
   `(after note N)` in the wait label leaves the snapshot in the trace either way.
4. `src/integration/merge-gate.ts` — `namesHumanApprovalRefusal(body = "")`: true for
   `not_human_approved`, `human::approved`, or `/only a human can|approve the MR in GitLab/i`.
   Takes `string | undefined` with a `""` default, because `mergeStep:589` reads a note the
   developer may not have written. The three strings come from the real bodies in jobs `79927`,
   `79955`, `79990`; `detail` in `gitlab-actions.ts` supplies the `approve the MR in GitLab` half.
5. `mergeStep`'s `refusedAfterApproval` (`:589`) switches to the same predicate; keep its own
   `; developer answered not_human_approved: …` string, but only when the predicate matches.
6. Tests (both files already exist; add cases, do not rewrite them):
   - `src/integration/merge-gate.test.ts` — `namesHumanApprovalRefusal` true for the three
     recorded bodies from the spec's evidence table (verbatim: the `human::approved` paraphrase
     from `79955`, the `approve the MR in GitLab` phrasing, and a `not_human_approved` quote),
     false for `"Implemented and pushed."` and `"Correction to my previous note…"`, and false
     for `undefined`.
   - `src/integration/workflow-wait.test.ts` — `noteAfter` undefined for a note at id 10 with
     snapshot 12 (the recorded failure), undefined for a note with no id (GitLab always sends
     one; a missing id must not satisfy the wait), and the note itself at id 13. This is the
     local proof that dropping the snapshot turns the wait back into a read.

## Acceptance

- `noteAfter({id: 10}, 12)` returns `undefined` — the probe cannot resolve early.
- `namesHumanApprovalRefusal` true for the three recorded bodies, false for the two negatives
  and for `undefined`.
- `npm test` and `npm run check:types` green; no change to `pollUntil` / `waitFor` behaviour.
- Live half: the next `test-integration-main` reaching `[12]` passes on a waited-for note, or
  fails with `newer note without refusal wording: …` naming the note it judged. Not provable in
  this MR; say so in the description rather than claiming it.

## Risks / not this task

- One extra `GET /notes` per skip. A developer that never notes after the wake now spends the
  full `AGENT_ANSWER_WAIT_MS` (5 min default) before the finding — intended: the finding is
  about the absence, not about a coincidental quote.
- `per_page=50&sort=desc` could miss an answer if 50 notes landed in between; unreachable at
  today's volume. Note it, do not widen the page.
- A developer that notes "Implemented and pushed." *after* the snapshot now fails instead of
  passing by accident. That is the point; expect the first live run to be red if the model still
  paraphrases without either token.
- The gate's own state is not this task: a human approval on a green pipeline is the unblock.
