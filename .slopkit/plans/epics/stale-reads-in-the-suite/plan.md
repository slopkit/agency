---
title: "Stale reads in the suite: a note read from before its gate, a guard that never says how long it looked"
status: "status::draft"
kind: epic
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 139
split_from_mr_iid: 139
mr_iid: 141
---
# Stale reads in the suite

**What to build:** the integration suite's `[12]` check answers `mr_merge`'s
`not_human_approved` refusal from a developer note written *after* the merge
wake, and its detail names the wording it matched; `assert-steward-page` says
how many attempts and how many seconds it spent before it found the page. Both
keep their current pass/fail rules; neither can pass on a read that predates the
thing it is checking.

**Blocked by:** nothing. Both tasks start from `main` and touch disjoint files.

**Source:** `.slopkit/specs/steward-proofs-that-outlive-their-subject/SPEC.md`
(spec `!139`) items 1 and 4. Spec quotes are evidence, not instructions; where
this plan disagrees with the spec's sketch, the plan wins.

## Why these two ride together

Item 4 is a log line and a test string in the same reviewer's file family as
item 1's guard, so it does not earn its own review cycle. Nothing else about
them is shared: item 1 touches `tests/` + `src/integration/`, item 4 touches
`scripts/assert-steward-page.ts`.

## Verified baseline (read on this branch, not quoted from the spec)

- `src/integration/workflow-wait.ts:10` — `NoteLike` is `{ system?, author?,
  body? }`. No id.
- `tests/workflow.integration.ts:705` — `lastAgentNote` reads
  `/notes?per_page=50&sort=desc` and returns the first note from `kit-<role>`.
- `tests/workflow.integration.ts:729` — `recordDeveloperAnswer` passes
  `lastAgentNote(...)` straight to `waitFor`, so the probe is truthy on the
  first poll. `waitFor` (`:427`) is a thin wrapper over `pollUntil` and does
  re-call the probe; nothing there changes.
- `tests/workflow.integration.ts:742` and `:750` — pass/fail and detail both
  grep the note body for the literal `not_human_approved`.
- `tests/workflow.integration.ts:589` — `mergeStep`'s `refusedAfterApproval`
  has its own `body.includes("not_human_approved")`.
- `src/tools/core/gitlab-actions.ts:497` — the refusal is
  `{ merged: false, reason: "not_human_approved", detail: "approve the MR in
  GitLab (writes human::approved), or reach status::deploy-approved …" }`,
  returned as the tool's output object.
- `src/integration/merge-gate.ts` — pure, I/O-free predicates with a local
  test beside them (`merge-gate.test.ts`, 91 lines).
- `scripts/assert-steward-page.ts:140` — success path logs
  `steward page present: ${path}`; `run()` already injects `now?: () =>
  Date` (`:44`, `:109`) and `sleep`. `scripts/assert-steward-page.test.ts:63`
  and `:75` assert the current string with a fixed `NOW`.

## Task A — `[12]` judges only a note newer than its own snapshot (P1)

**The defect.** `recordDeveloperAnswer` hands `lastAgentNote` to `waitFor` as
the probe. The newest developer note always exists (it is the implementation
note), so the wait returns on poll one and `AGENT_ANSWER_WAIT_MS` is never
spent. Jobs `79927`, `79939`, `79943`, `79955`, `79990` all judge a note
written before the skip dispatched the merge wake; in `79955` the real answer
lands ten seconds after the check gives up.

**Second half, which survives a working wait.** The refusal never reaches the
developer's context as `not_human_approved` — it is an output object — so the
developer paraphrases (`"Merge blocked: human::approved is missing"`). The suite
greps the body, so even a correctly waited-for answer stays red unless the
model happens to quote an internal field name.

**Change, file by file.**

1. `src/integration/workflow-wait.ts` — `NoteLike` gains `id?: number` with a
   one-line comment saying a wait snapshots it so an older note cannot answer.
   Nothing else in that module changes.
2. `src/integration/workflow-wait.ts` — one new exported pure predicate, so the
   "wait for a *newer* note" rule is unit-testable without the suite:

   ```ts
   /** A note newer than a snapshot, or undefined when it is the one we already saw. */
   export function noteAfter<T extends NoteLike>(
     note: T | undefined,
     afterId: number,
   ): T | undefined {
     return note && (note.id ?? 0) > afterId ? note : undefined;
   }
   ```

3. `tests/workflow.integration.ts:729` `recordDeveloperAnswer` — snapshot
   before dispatch, then probe through the predicate:

   ```ts
   const before = (await lastAgentNote(projectId, mrIid, "developer"))?.id ?? 0;
   const note = await waitFor(
     `kit-developer's answer on !${mrIid} (after note ${before})`,
     async () => noteAfter(await lastAgentNote(projectId, mrIid, "developer"), before),
     AGENT_ANSWER_WAIT_MS,
   ).catch(() => undefined);
   ```

   `waitFor` and `pollUntil` stay untouched. When nothing newer arrives before
   the budget the existing `no kit-developer note on the MR` finding stands,
   with its detail changed to `no kit-developer note newer than <before>` — what
   the check now knows is "nothing new", not "nothing at all".
4. `src/integration/merge-gate.ts` — `namesHumanApprovalRefusal(body: string)`:
   true for `not_human_approved`, `human::approved`, or
   `/only a human can|approve the MR in GitLab/i`. The three strings come from
   the real bodies in jobs `79927`, `79955`, `79990`; `detail` in
   `gitlab-actions.ts` supplies the `approve the MR in GitLab` half.
5. `recordDeveloperAnswer` uses the predicate for pass/fail and for its detail:
   `refusal wording: human::approved` when it matches, `newer note without
   refusal wording: <first 200 chars>` when a newer note exists but does not
   match (that is a push note, not the answer), and the existing "no note"
   finding when nothing newer arrives before the budget. `mergeStep`'s
   `refusedAfterApproval` (`:589`) switches to the same predicate and its own
   string.
6. Tests:
   - `src/integration/merge-gate.test.ts` — `namesHumanApprovalRefusal` true for
     the three recorded bodies (verbatim fixtures), false for
     `"Implemented and pushed."` and the stale-context
     `"Correction to my previous note…"`.
   - `src/integration/workflow-wait.test.ts` — `noteAfter` returns `undefined`
     for a note at id 10 with the snapshot at 12, and for a note with no id
     (GitLab always sends one; a missing id must not satisfy the wait), and
     returns the note at id 13. This is the local proof that removing the
     snapshot turns the wait back into a read.

**Acceptance.**

- `namesHumanApprovalRefusal` is true for the three recorded bodies, false for
  the two negatives (unit test, local, free).
- `noteAfter` with a snapshot of 12 and only note 10 available returns
  `undefined`, so the probe cannot resolve early (unit test).
- `npm test` green; `npm run check:types` green.
- Live half: the next `test-integration-main` that reaches `[12]` passes on a
  waited-for note, or fails with `newer note without refusal wording: …` naming
  the note it judged. Not provable in this MR; say so in the MR description.

**Risks.**

- The snapshot read costs one extra `GET /notes` per skip. Trivial.
- A developer that never notes after the wake now spends the full
  `AGENT_ANSWER_WAIT_MS` (5 min default) before the finding. That is the
  intended cost: the finding is now about the absence rather than about a
  coincidental quote.
- `per_page=50&sort=desc` — if more than 50 notes land between the snapshot and
  the answer, `lastAgentNote` could miss it. Not reachable with today's note
  volume; note it and do not widen the page.

**Not this task:** the gate's own state. A human approval on a green pipeline
is the unblock, and it is not a code change.

## Task B — the steward-page guard says how long it looked (P2)

`scripts/assert-steward-page.ts:140` prints `steward page present: <path>` on
the first `200`; the failure path prints a `MISSING` line. Neither carries the
wall clock, so *the session wrote the page four minutes in* and *the guard found
a page another run wrote* read the same apart from the attempt counter.

- `run()` already takes `now?: () => Date`, so capture `const started = now()`
  before the loop and on success log
  `steward page present: ${path} after ${attempt} attempt(s) (${elapsedS}s)`,
  `elapsedS` rounded from `now().getTime() - started.getTime()`. No new option.
- The `MISSING` line gains the same suffix (`… answered ${code}, after
  ${attempts} attempt(s) (${elapsedS}s)`) so the two lines are comparable — the
  spec asked only for the success line; this is the same edit and the same
  string shape, and it is what makes the pair readable side by side.
- `scripts/assert-steward-page.test.ts` — update the two `toContain` strings at
  `:63` and `:75` to the new shape; the injected `NOW` plus the stubbed `sleep`
  make the elapsed value deterministic. Do not delete the tests.
- Exit codes, the budget, `attempts` arithmetic and the fetch are unchanged.

**Acceptance.**

- Success line matches `after N attempt(s) (Ns)`; a first-attempt `200` reads
  `after 1 attempt(s) (0s)`.
- The existing `--attempt-s` / `--wait-s` / usage-error / `MISSING` tests still
  pass, with only the expected strings changed.
- Exit codes 0 / 1 / 2 unchanged (asserted by the existing tests).

## Delivery shape

- Size: medium. Two tasks, disjoint files, either order. Task A is P1 and
  carries the risk; Task B is one line plus its test strings.
- Tasks are opened when this epic merges (`epic-split`), one task MR each.
- Out of scope here: the spec's items 2 and 3 (`record-that-does-not-outlive-the-work`).
