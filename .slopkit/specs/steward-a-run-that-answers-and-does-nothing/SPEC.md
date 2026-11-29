---
title: A run that answers and does nothing is prompted again, not waited on
kind: spec
mr_iid: 267
---
# A run that answers and does nothing is prompted again, not waited on

## Problem Statement

The nightly steward run is dispatched, answered, and then does nothing, and every surface says it
was fine. On 2026-11-28 the dispatch job printed
`steward-daily create id=7c4c349d-… pruned=0 verdict=accepted` at 02:03:55Z, the session it created
made **zero tool calls**, and the guard polled for the page until 02:33:53Z before printing
`ERROR: MISSING roles/steward/daily/2026-11-28.md (slopkit/kit-memory answered 404) after 120
attempt(s) (1824s)`. There is no `roles/steward/daily/2026-11-28.md` in `slopkit/kit-memory`, so
the review that should have read yesterday's page had nothing to read.

This is the second occurrence of one shape, and the first was recorded as evidence two nights
later:

| night | dispatch job | session | session shape | guard job | guard line |
|---|---|---|---|---|---|
| 2026-11-25 | `91699` `verdict=accepted` | `kit-cron-steward-2026-11-25` | 7 batches, **0 tool calls**, 1 submission | `91700` | `MISSING … after 120 attempt(s) (1827s)` |
| 2026-11-28 | `93290` `verdict=accepted` | `kit-cron-steward-2026-11-28` | 7 batches, **0 tool calls**, 1 submission | `93291` | `MISSING … after 120 attempt(s) (1824s)` |

A night that works looks nothing like this: on 2026-11-27 the guard found the page at attempt 28,
02:10:25Z, 416 s after dispatch. So the page arrives in about seven minutes when the session works,
and never when it does not.

Two things keep the failure quiet:

- `verdict=accepted` is a statement about the call, and the code says so
  ([`daily-session.ts`](../../../src/runtime/daily-session.ts): "It is a verdict about the turn
  starting, never about the work the turn produces"). The only later check is a file.
- The guard is a page-watcher, not a run-watcher: a session that has already finished is
  indistinguishable from one that is thinking, so the job spends thirty minutes on a page that
  cannot arrive and then reports the absence, not the cause.

On 11-28 the miss also arrived inside a morning that was already red four times over: pipelines
`18730`, `18755`, `18767` all failed at `wait` with `error: deployment "relay" exceeded its
progress deadline`, so the one job that named the steward's failure was one red pipeline among
four.

## Solution

A dispatch is not the work. The job that dispatches the steward session stays alive long enough to
see the run begin — two page reads and one session read are enough to tell a working run from a
finished one — and when the session has stopped without the page it is prompted once more, with a
sentence that names what the last turn failed to do. The guard keeps its own job and its own red,
so the pipeline still fails when neither attempt writes anything, and its line can now say the
session finished rather than leaving a reader to guess between slow and dead.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one new decision (a session that stopped without its artifact is re-prompted once),
  two callers, and the tests that pin both.

## User Stories

1. As a person reading a red maintenance pipeline, I want the steward's dispatch job to say whether
   the session is working or finished without a page, so I know whether to wait or to act.
2. As the steward who reads the wiki, I want a session that answers and stops to be prompted a
   second time in the same night, so a nightly review is not lost to one empty turn.
3. As the maintainer of the guard, I want one reader for the page that both the dispatch job and the
   guard use, so "missing" means the same thing on both sides.

## Implementation Decisions

**One page reader.** The page path and the status classification move out of
[`scripts/assert-steward-page.ts`](../../../scripts/assert-steward-page.ts) into a dependency-free
module under `src/memory/`, so the guard and the dispatch job read the page through the same
function and the guard keeps its "imports nothing but node built-ins and this repo" property. The
classification the guard already documents stays exactly as it is: `present`, `not-yet` (`404`),
`cannot-read` (permanent `4xx`), `could-not-read` (transient `4xx`, `5xx`, thrown read).

**The dispatch job watches the run it dispatched.**
[`src/cli/steward-daily.ts`](../../../src/cli/steward-daily.ts) gains a watch after a successful
dispatch:

- poll the page every 15 s for up to 12 minutes (`--watch-s`, default 720) — under the guard's
  30-minute budget, so a re-prompt still lands while the guard is waiting;
- on each miss, read the day's session by name through the client the dispatch already holds and
  judge it with the status helpers the repo already uses for this question
  (`src/runtime/session.ts`: working vs not);
- a working session is waited on and nothing else is done;
- a session that is not working (finished, failed, or gone) is prompted **once**, with one sentence
  naming the missing page and instructing the next turn to write it and continue the review, and
  the watch keeps polling to the end of its window;
- a session read that throws is not a verdict: the watch keeps polling and never fails the job on a
  read, which is the rule the dispatch's own read-back already follows.

**The watch never re-creates a session and never deletes one.** `create` is not idempotent and a
second session on the same day would be two writers on one page; a prompt is the same recovery the
relay already performs for a silent wake.

**The watch does not move the red.** A missing page at the end of the watch exits `0` and prints
what it saw (`page=missing session=idle prompted=1`); `steward-page` remains the job that fails.
The dispatch job's exit codes keep their current meanings, including `75` for a runtime it could
not reach.

**The ledger line is one line per event:** what was dispatched, when the session was read and what
it said, whether a prompt was sent, and how the wait ended. Two nights of this shape are only
legible in retrospect because the facts were in three different jobs.

**No new secret.** The dispatch job already holds the runtime URL and token
(`stewardCreateEnv`); the guard still reads nothing but GitLab.

## Testing Decisions

Behaviour is observed through the dispatch entry point, at the seam the existing test already
takes: a fake runtime client and a fake page reader. The cases that matter are the four states —
page present before the first miss (no prompt), session working to the end of the window (no
prompt), session finished with no page (exactly one prompt, then a second read), and session read
throwing (no prompt, no failure) — plus the guard's own suite staying green on the extracted
reader, so the two callers cannot drift.

Prior art: [`src/cli/steward-daily.test.ts`](../../../src/cli/steward-daily.test.ts) for the fake
client, and the guard's existing tests for the four page classes.

## Out of Scope

- Why a turn can answer with zero tool calls. That is the model's or the brief's problem, not this
  lane's; this spec makes the failure visible and recoverable, not impossible.
- `wait` failing on four consecutive schedules on 2026-11-28 because the relay rollout never
  completed. The deploy lane owns that, and the night's work still ran.
- Any change to the guard's 30-minute budget, its job name, or the `kit::docs` and `!246` lanes it
  is not about.
- Re-dispatching on nights when the session is still working at the end of the watch: the guard is
  the only thing that sees the whole half hour.

## Further Notes

The re-prompt is the relay's silent-wake recovery applied to the daily lane; the relay re-dispatches
a silent wake exactly once with the same prompt, and this follows that trade rather than inventing a
second one. Research notes for this item, with the primary sources, are in
[RESEARCH.md](./RESEARCH.md).
