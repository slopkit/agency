---
title: A failed daily session is replaced, not prompted
kind: spec
mr_iid: 357
---
# A failed daily session is replaced, not prompted

Steward review, 2026-12-20 (pipeline `21360`, scheduled 02:03 UTC). Tonight's `stalled-merges` and
`cleanup-projects` jobs were read first, then the seven days to 2026-12-19, every open `kit::*`
merge request, and the 19 December maintenance pipeline and its sessions.

## Problem Statement

On 2026-12-19 the daily steward review was lost because the session failed before its first turn.
Pipeline `20752` (`schedule`, sha `ce81f80f`, 02:03:15Z) dispatched the session and watched it:

- `105211` `steward-review` printed
  `steward-daily create id=201b7963-afbe-4d19-8f41-14f056b15e9f pruned=1 verdict=accepted` at
  02:04:13Z.
- Twenty seconds later it read `watch session=failed name=agency-steward-2026-12-19` and tried the
  watch's one recovery:
  `watch prompt=refused session=failed id=201b7963-afbe-4d19-8f41-14f056b15e9f error=session/prompt failed: 409 session 201b7963-afbe-4d19-8f41-14f056b15e9f is failed`.
- It polled the missing page for the rest of its window and closed with
  `watch page=missing session=failed prompted=0` at 02:16:53Z; the job exited `0`.
- `105212` `steward-page` went red at 02:36:18Z with
  `ERROR: MISSING roles/steward/daily/2026-12-19.md (slopkit/kit-memory-flat-wiki answered 404) after 120 attempt(s) (1898s)`.

There is no `roles/steward/daily/2026-12-19.md` in the wiki, so the series has a gap and the
19 December review never ran.

The watch recovery was built for the 11-28 case, where a session answered and then stopped without
the page (spec at
[`.slopkit/specs/steward-a-run-that-answers-and-does-nothing/SPEC.md`](../steward-a-run-that-answers-and-does-nothing/SPEC.md)).
Its rule was "one prompt, naming the day's page", and it grouped a finished, failed or missing
session under that one action. A session that failed before its first turn is not a finished turn:
the repository's own status rule in [`src/runtime/session.ts`](../../../src/runtime/session.ts)
says a failed session is not resumable because "there is nothing to wake", and the runtime agrees
by refusing the prompt with `409 session ... is failed`. The watch then has no action left while
the guard waits out its half hour. The shared dispatch path accepts a `create` when the runtime
answers it and cannot know that the new session fails seconds later, so the failure reaches the
watch and stops there.

## Solution

When a session the steward watch is following fails before writing the day's page, the watch
replaces it once with a fresh session for the same day instead of prompting the dead one. The
replacement receives the same prompt, clone, environment and day context as the first dispatch,
and the trace names the failed session and the outcome of the replacement. The page guard keeps
its own red, and a session that answered and stopped keeps its existing one re-prompt.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one decision (choose replacement instead of prompt by session status), in the watch
  that already reads the session, reusing the shared daily dispatch inputs; no new lane, route or
  secret.

## User Stories

1. As the steward reading the wiki, I want a daily session that fails before its first turn to be
   replaced once in the same night, so a failure in the runtime's create path does not leave the
   day without a review.
2. As a person reading a red maintenance pipeline, I want the dispatch trace to show that the
   session failed and whether a replacement was started, so the missing page is not the first
   and only evidence of what happened.
3. As a maintainer, I want the replacement to use the same session name, prompt, clone and day
   context as the first dispatch, so the fresh session is indistinguishable from a first attempt
   and writes the same page.
4. As a maintainer, I do not want a live session deleted or a failed session prompted again: a
   replacement is attempted at most once, and only for a session that is failed or absent.

## Implementation Decisions

**Recovery follows the session status.** On a page miss the watch reads the day's session and
judges it by what the runtime says, not by one recovery for every non-working state:

- `creating` or `running` is working and is left alone.
- `idle` (a live session whose turn ended) keeps today's recovery: one prompt naming the day's page
  and asking the next turn to write it and continue the review.
- `failed`, and a session absent after an accepted create, is a dead session and gets one
  replacement: the failed same-day session is removed and a fresh session is created under the
  same name with the same prompt, clone, environment and day context as the first dispatch.
- A session that reports another non-live status keeps the one prompt attempt, as today.

No prompt is sent to a session the runtime reports as failed; the runtime's answer that a failed
session cannot be prompted is the reason the action changes.

**One of each recovery at most.** The watch may prompt once and replace once in a run; neither is
retried after a refusal or an unconfirmed answer. The two are independent: an idle session that is
prompted and then read as `failed` still gets its one replacement, and a refused prompt does not
spend it. A replacement that starts and then fails again does not start a third session. The
recovery is bounded by the watch window that already exists, so the guard's thirty minutes still
outlive it.

**Never delete a live session.** Replacement deletes only the same-day session the read reported
`failed`, through the same non-live replacement the shared daily dispatch already performs. A
session reported `creating`, `running` or `idle` is never deleted. Because the shared dispatch
already replaces a non-live same-day session, the replacement uses that dispatch's inputs and
rules rather than a second create path.

**The trace names both halves.** Every session read keeps its existing `watch session=<status>`
line. A replacement prints one line with its outcome (`accepted`, `refused` or `unconfirmed`) and
the new session id, and the closing watch line carries the replacement count beside `prompted`.
The watch still exits `0`; the page guard remains the job that fails the pipeline when no page
arrives. Exit codes, the watch window and the guard's budget do not change.

**No new credential and no pipeline change.** The dispatch job already holds the runtime client and
the create inputs it used minutes earlier.

## Testing Decisions

The existing steward daily suite is the seam: a fake runtime client and a fake page reader through
the dispatch entry point, observing printed lines, page reads and the session calls in order. The
watch as written prompts any non-working status, so no case today prompts a first-read `failed`
session; the cases that change are the absent-session watch case and the refused-prompt case
whose second read is `failed` (both assert no create or delete). Update those and add:

- a session that reads `failed` while the page is missing produces one delete of that session and
  one create under the same name and prompt, and the watch reports one replacement and no prompt;
- a session whose first read is working, then fails without the page, is replaced once; a failed
  replacement create or a read that stays failed produces no second create or delete;
- an idle session still gets one prompt and no delete or create, and a running session gets
  neither, keeping the 11-28 idle and waiting cases unchanged; a refused prompt whose later read
  is `failed` still gets its one replacement;
- a session read as absent through the run entry point after an accepted create is replaced once;
  a watch called with no create inputs still reports absent and acts nothing.

The shared daily dispatch tests already cover replacement of a non-live same-day session; no new
runtime seam or fake is introduced. The page guard's tests stay unchanged.

## Out of Scope

- The guardian, janitor, indexer and documenter-sweep daily lanes. They share the dispatch
  algorithm but run no watch or page guard; giving them one is a separate change.
- Re-running the lost 2026-12-19 review or backfilling `roles/steward/daily/2026-12-19.md`. The gap
  is recorded in that day's absence and today's entry.
- Diagnosing why the session failed twenty seconds after create, beyond the runtime's own status.
  The 19 December agentix saturation and 524s, the GitLab upgrade, and the 11:22 to 11:33Z 521
  webhook window are the day's incidents; this change survives a failed create regardless of
  cause.
- The open work merge requests left from 19 December (`!317`, `!318`, `!319` at deploy-approved
  with conflicts, `!322` at `status::documenting`) and the `stalled-merges` age horizon. Those are
  the merge lane's concern.
- The thirty-minute page guard, the dispatch retry and exit-code contract for failures before a
  session exists, and the one-prompt recovery for a live idle session.

## Further Notes

- **Rejected: keep prompting the failed session.** The runtime answers `409 session ... is failed`,
  and the repository already treats `failed` as a session with nothing to wake. Repeating a call
  that is known to be refused only spends the watch window.
- **Rejected: let the page guard create a replacement when it goes red.** The guard runs after the
  watch window and reads only GitLab; giving it runtime credentials and a second create path would
  duplicate the dispatch job and delay recovery by twenty minutes.
- **Rejected: wait inside dispatch for the session to prove it started.** That would make every
  daily lane slower for a failure the watch can already see, and it still races a session that
  fails later in its first turn.
- **Why the 11-28 rule is split, not replaced.** An idle session ended a turn and can continue the
  conversation with the page as its next instruction. A failed session has no transcript to
  continue; a fresh session is the only thing that can write the page.
- **Priority:** P1. This is the second distinct lost-night shape (zero tool calls on 11-25 and
  11-28, failed create on 12-19) and the only cross-project review the fleet runs. One night is
  already missing from the wiki.

## Sources

- Temporal Documentation, "Failures": a Workflow Execution Failure closes the execution with a
  Failed status, and the service makes no more attempts to progress it.
  https://docs.temporal.io/references/failures
- Temporal Documentation, "Non-Retryable Errors": permanent failures cannot be fixed by repeating
  the call, and retrying them wastes time and resources; the workflow handles the failure as a new
  decision. https://docs.temporal.io/design-patterns/non-retryable-errors
- Anthropic, "Building effective agents": ground each step in the environment's real state, and
  start with the simplest solution that works.
  https://www.anthropic.com/research/building-effective-agents
