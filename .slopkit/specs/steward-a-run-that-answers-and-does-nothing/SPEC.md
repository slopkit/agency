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
see the run begin — a page read and a session read are enough to tell a working run from a finished
one — and when the session has stopped without the page it is prompted once more, with a sentence
that names what the last turn failed to do. The guard keeps its own job and its own red, so the
pipeline still fails when neither attempt writes anything, and its line can now say the session
finished rather than leaving a reader to guess between slow and dead.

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
3. As the maintainer of the guard, I want one reader for the page that both the dispatch job and
   the guard use, so "missing" means the same thing on both sides.

## Implementation Decisions

**One page reader, one classification.** The page path and the status classification are shared by
the guard and the dispatch job instead of being restated for the second caller. The four classes the
guard already documents stay exactly as they are: `present`, `not-yet` (`404`), `cannot-read`
(permanent `4xx`), `could-not-read` (transient `4xx`, `5xx`, thrown read). The shared reader stays
free of package dependencies, because the guard's job deliberately installs nothing, and it is the
only place that knows where the page lives.

**The dispatch job watches the run it dispatched.** After a successful dispatch, the job:

- polls the page on the guard's own 15-second spacing for up to 12 minutes (configurable, default
  720 s) — deliberately under the guard's 30-minute budget, so a re-prompt still lands while the
  guard is waiting rather than after it gave up;
- on each miss, reads the day's session by the name it just dispatched, through the client it
  already holds, and judges it with the working-versus-finished rule the repository already uses
  for this question (the one the relay's silent-wake detector reads: a session is working while it
  is live and not `idle`);
- waits on a working session and does nothing else;
- treats a session that is not working — finished, failed, or no longer there — as the recovery
  case: one prompt, naming the day's page and telling the next turn to write it and continue the
  review, then the watch keeps polling to the end of its window.

**A prompt, not a re-create.** Resuming the same session continues the conversation the first turn
already had, which is the recovery the relay already performs for a silent wake. A second session
on the same day would mean a second clone, a second transcript, and two writers on one page. The
watch creates nothing and deletes nothing; the dispatch's existing replacement of a stale same-day
session happens before the watch and is unchanged.

**Reads never decide anything.** A page read that throws and a session read that throws are both
"try again next poll", never a verdict — the same rule the dispatch's own read-back follows. A
prompt the runtime refuses is reported and not retried: the watch prompts once, which is the whole
recovery policy.

**The watch does not move the red.** Reaching the end of the window without a page exits `0` and
prints one line saying what it saw (`page=missing session=<status> prompted=<n>`); the guard job
remains the thing that fails the pipeline. The dispatch job's exit codes keep their current
meanings, `75` included, so its existing retry-on-`75` rule still describes the same failure.

**One line per event in the dispatch job's log:** what was dispatched, when the session was read
and what it said, whether a prompt was sent, and how the wait ended. Two nights of this shape are
only legible in retrospect because those facts were spread across three jobs.

**No new credential and no pipeline change.** The dispatch job already holds the runtime URL and
token and already reads the memory project with its GitLab token; the guard still reads nothing but
GitLab. The two jobs already start together with no ordering between them, so widening the dispatch
job's runtime costs wall-clock time and nothing else.

## Testing Decisions

Behaviour is observed through the dispatch entry point, at the seam its existing tests already
take: a fake runtime client and a fake page reader. That keeps the four states observable without
an HTTP hop: page present on the first read (no prompt), session working to the end of the window
(no prompt, no re-create), session not working with no page (exactly one prompt, whose text names
the day's page, and a further read afterwards), and a session read that throws (no prompt, no
failure). A page read that throws belongs in the same suite, since it is the same rule.

The guard's own suite must stay green on the extracted reader, and it should assert the classes, not
the module it imports, so the two callers cannot drift apart. Prior art: the existing steward daily
dispatch tests for the fake client and the injected sleeper, and the guard's tests for the four page
classes.

## Out of Scope

- Why a turn can answer with zero tool calls. That is the model's or the brief's problem, not this
  lane's; this spec makes the failure visible and recoverable, not impossible.
- `wait` failing on four consecutive schedules on 2026-11-28 because the relay rollout never
  completed. The deploy lane owns that, and the night's work still ran.
- Any change to the guard's 30-minute budget, its job name, or the `kit::docs` and `!246` lanes it
  is not about.
- Re-dispatching, or re-prompting more than once, on nights when the session is still working at the
  end of the watch: the guard is the only thing that sees the whole half hour.
- The dispatch's existing rule for a stale same-day session (replace it), and its retry ladder for
  reads that ran out. The watch sits after both.

## Further Notes

The rejected alternative was to let the guard judge the session instead of the page: it would need
the runtime credential in the one job that deliberately holds nothing but its GitLab token, and it
would move the "is it working?" question to the last moment instead of the first.

The re-prompt is the relay's silent-wake recovery applied to the daily lane; the relay re-prompts a
silent wake exactly once rather than inventing a second policy, and this follows that trade.
Research notes for this item, with the primary sources, are in [RESEARCH.md](./RESEARCH.md).
