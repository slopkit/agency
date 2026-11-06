---
title: The steward-page guard says how many attempts and how many seconds it looked
status: "status::draft"
kind: task
parent: stale-reads-in-the-suite
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 141
split_from_mr_iid: 141
mr_iid: 145
---
**Epic:** `.slopkit/plans/epics/stale-reads-in-the-suite/plan.md` (Task B). **Spec:** `!139` item 4.

## Problem

`scripts/assert-steward-page.ts:140` prints `steward page present: <path>` on the first `200`; the failure path prints a `MISSING` line. Neither carries the wall clock, so *the session wrote the page four minutes in* and *the guard found a page another run wrote* read the same apart from the attempt counter.

## Baseline (verified on `main`)

- `scripts/assert-steward-page.ts:140` — `log(\`steward page present: ${path}\`)`, then `return 0`.
- `run()` already takes `now?: () => Date` (with `sleep`), so no new option is needed.
- `scripts/assert-steward-page.test.ts:63` and `:75` assert the current string with a fixed `NOW`.

## Change

- Capture `const started = now()` before the loop; on success log `steward page present: ${path} after ${attempt} attempt(s) (${elapsedS}s)`, `elapsedS` rounded from `now().getTime() - started.getTime()`.
- The `MISSING` line gains the same suffix (`… answered ${code}, after ${attempts} attempt(s) (${elapsedS}s)`) so the two lines are comparable.
- `scripts/assert-steward-page.test.ts` — update the two `toContain` strings at `:63` and `:75` to the new shape; the injected `NOW` plus the stubbed `sleep` make elapsed deterministic. Do not delete the tests.
- Exit codes, the budget, `attempts` arithmetic and the fetch are unchanged.

## Acceptance

- Success line matches `after N attempt(s) (Ns)`; a first-attempt `200` reads `after 1 attempt(s) (0s)`.
- The existing `--attempt-s` / `--wait-s` / usage-error / `MISSING` tests still pass, with only the expected strings changed.
- Exit codes 0 / 1 / 2 unchanged (asserted by the existing tests).
- `npm test` and `npm run check:types` green.
