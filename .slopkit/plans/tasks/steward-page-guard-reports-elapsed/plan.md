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

`scripts/assert-steward-page.ts` prints `steward page present: <path>` on the first `200`
(`:139` on `main`); the failure path prints a `MISSING` line (`:143`). Neither carries the wall
clock, so *the session wrote the page four minutes in* and *the guard found a page another run
wrote* read the same apart from the attempt counter. Job `80010` is the case: 24 attempts of
`404` and then a `present` line that says nothing about when it arrived.

## Baseline (verified on `main`)

- `scripts/assert-steward-page.ts:139-146` — the success branch is
  `if (/^2\d\d$/.test(code)) { log(\`steward page present: ${path}\`); return 0; }`; the failure
  line is `logError(\`ERROR: MISSING ${path} (${MEMORY_PROJECT} answered ${code})\`)` after the loop.
- `run()` already takes `now?: () => Date` alongside the injected `sleep`, `log`, `logError` and
  `fetchImpl` (`RunOptions`). No new option is needed. The port calls `now()` once already, at
  `parseArgs(args, now())` for the default date.
- `scripts/assert-steward-page.test.ts` pins `now: () => NOW` with one fixed `NOW`, and its
  `sleep` stub resolves instantly. Two assertions name the full success string (`:63`, `:75`);
  the two `MISSING` assertions (`:84`, `:93`) name the full failure string. Both suites use
  `toEqual` / `toBe` on the exact line, so any change to the shape is a visible red.
- `scripts/assert-required-env.test.ts:370` only asserts the YAML still calls the script; it
  never reads its output. `.gitlab-ci.yml:519-521` invokes it with `--date` / `--wait-s` only.
  Neither changes.

## Change

`elapsedS` is the only new name the developer invents; the rest is the existing loop.

1. **Start clock before the loop.** After `attempts` is computed (so `parseArgs` has already
   consulted `now()` and cannot skew the reading) and before `let code = "000"`:
   `const started = now().getTime();`.
2. **One small helper, because both branches need the same arithmetic.** Below `pageUrl`, export
   nothing new unless it reads better locally — a two-use closure is fine:

   ```ts
   // Whole seconds, rounded: a sub-second answer is "0s", and the reader is
   // comparing minutes, not milliseconds.
   const elapsedS = () => Math.round((now().getTime() - started) / 1000);
   ```

   `Math.round`, not `Math.floor`: 59.6 s of polling should read `60s`, since the reader is
   asking "how long did it look", not "how many whole seconds completed". One comment; no
   `--precise` flag.
3. **Success line** (`:139`):
   `log(\`steward page present: ${path} after ${attempt} attempt(s) (${elapsedS()}s)\`);` — then
   `return 0`. The `attempt` in scope is the loop's, which is the one that got the `200`.
4. **Failure line** (`:143`) gains the same suffix:
   `logError(\`ERROR: MISSING ${path} (${MEMORY_PROJECT} answered ${code}) after ${attempts} attempt(s) (${elapsedS()}s)\`)`
   — keep `MISSING <path>` and the parenthesised project/answer contiguous, since that is what
   an operator greps and what the existing tests assert on. The elapsed suffix goes last.
5. **Unchanged on purpose:** exit codes 0 / 1 / 2, the `--wait-s` / `--attempt-s` parse and the
   `ceil` budget, the no-sleep-after-last-attempt rule, the fetch and its 30 s timeout, the
   per-attempt `attempt <i> <code> <path>` line. If a change touches any of these, it is not
   this task.
6. **No `console.log` of the clock anywhere else.** The per-attempt lines stay as they are; a
   timestamp per attempt would change 24 lines of trace for a question nobody asked.

## Tests (`scripts/assert-steward-page.test.ts`)

The stub clock is what makes this provable without sleeping; advance it, do not freeze it.

- `base()` gains an optional clock. The cheapest shape is a mutable `Date` the stub advances on
  sleep, so elapsed follows the sleeps the test already asserts:

  ```ts
  function base(codes, args = [], stepS = 0) {
    let t = NOW.getTime();
    // …sleep stub: sleeps.push(ms); t += ms; (or t += stepS*1000 when stepS is given)
    // …now: () => new Date(t)
  }
  ```

  Two knobs is one too many; prefer `sleep` advancing the clock by the argument it was given
  (`t += ms`) and drop `stepS`. The real loop sleeps `attemptS * 1000`, so elapsed equals the
  summed sleeps with no second source of truth.
- **First attempt, zero elapsed:** update the `toEqual` at `:61-65` to
  `after 1 attempt(s) (0s)`. No sleep happened, so the clock never moved. This is the
  acceptance line.
- **Polled success:** the `:73-76` case (`--wait-s 45 --attempt-s 15`, two sleeps of `15_000`)
  becomes `after 3 attempt(s) (30s)` — and it proves the clock is read at the `200`, not at
  entry.
- **Budget exhausted (`:80-85`):** `--wait-s 30 --attempt-s 15` → one sleep → `MISSING … after
  2 attempt(s) (15s)`. Note the asymmetry the suffix makes visible: `2` attempts but only one
  sleep, which is the no-sleep-after-last-attempt rule spelled out in the line.
- **Network error (`:88-94`):** `--wait-s 15` → one attempt, no sleep → `after 1 attempt(s) (0s)`.
- **Optional, one new case:** a stub clock that advances on `now()` itself (or a `--wait-s 100
  --attempt-s 15` run) so a *fractional* elapsed is rounded — assert `Math.round` behaviour once
  rather than trusting it. Keep it to one test; if the existing three cover the arithmetic, skip
  it and say so in the MR.
- Do not delete or rename the six existing tests. Only the strings and the `base()` helper move.

## Acceptance

- First-attempt `200` reads `steward page present: roles/steward/daily/<date>.md after 1 attempt(s) (0s)`.
- A polled success reads `after 3 attempt(s) (30s)` for two 15 s sleeps; the `MISSING` line reads
  `after 2 attempt(s) (15s)` for a one-sleep budget.
- Exit codes 0 / 1 / 2 unchanged, asserted by the existing tests, which stay in place.
- `npm test` and `npm run check:types` green.
- The live half is not provable here: the next scheduled `steward-page` job (`KIT_RUN_MAINTENANCE=1`)
  is the first trace that carries a real elapsed value. Say so in the MR description; do not claim
  it verified.

## Risks

- **A frozen clock in the test hides a broken diff.** If the developer keeps `now: () => NOW` and
  only edits the expected strings, every assertion passes with `0s` and nothing proves the clock is
  read. The moving stub clock is the point of the test change; a plan that only updates strings
  would pass review and prove nothing.
- **`now()` called twice per branch** (once for the start, once for the suffix) is fine here; the
  injected clock is a pure function in tests and a cheap syscall live. Do not memoise it into a
  module-level `Date.now()` — that would make it untestable again.
- **Rounding choice is a judgement, not a requirement.** If review prefers `Math.floor`, it is a
  one-word swap plus the `30s` expectation; either way the test must pin the edge.

## Files

- `scripts/assert-steward-page.ts` — start clock, `elapsedS`, two log strings.
- `scripts/assert-steward-page.test.ts` — moving stub clock, four string expectations.
- Nothing else: no YAML, no CI job, no docs page (the guard's own header comment gains nothing —
  the line explains itself).
