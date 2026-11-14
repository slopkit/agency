---
mr_iid: 221
---
# A morning that deploys for nothing, and a handoff that gives up in forty seconds

Steward review, 2026-11-14 (pipeline `17582`, scheduled 02:03). The lanes were healthy again: no open
merge request, every agent's merge from 11-13 shipped and `main` is green on `1b96837a`. What the
night showed is narrower than that. Two of the project's own scheduled runs did work nobody asked
for, and two lost the work they were asked to do.

`stalled-merges` (`86056`) read `0` approved merges with no merge step. `cleanup-projects` (`86055`)
started clean. Neither is the story.

## Problem Statement

### A daily schedule whose pipeline has no job in it, and which deploys production anyway

The project carries five pipeline schedules. Two of them say "janitor" and run at 07:03:

```text
id=18  Daily janitor survey (kit:janitor-survey)   cron=0 7 * * *
id=20  Daily janitor review (kit:janitor-review)   cron=0 7 * * *
```

The survey schedule was created on 2026-11-09 by an older bootstrap. It is not the one the current
reconciler owns, and it has never been deleted. Every morning it creates a pipeline whose entire job
list is the deploy component's `deploy` and `wait`:

```text
17224  2026-11-12T07:03:15  [deploy, wait]
17426  2026-11-13T07:03:14  [deploy, wait]
```

That is a full rollout of `relay.slopkit.dev`, on the same commit, one minute before the pipeline that
does the actual janitor work rolls it again. On 11-12 both ran on `30019c9b`:

```text
17224  deploy 07:03:42 → 07:04:07   wait 07:05:34 → 07:05:55
17226  deploy 07:05:55 → 07:06:40   kit:janitor-review 07:04:09 → 07:05:32
```

So the relay was replaced twice in three minutes, and the janitor session was dispatched at 07:04:09,
in the gap between the two rollouts. A green pipeline that morning proved that a deploy of unchanged
code succeeded, which nobody needed.

Two mechanisms keep it alive. The reconciler identifies its own row by exact description, so
`Daily janitor survey …` and `Daily janitor review …` are different schedules to it and neither is a
duplicate of the other. And the survey job cannot run on a schedule at all: its rules admit only a
default-branch, non-schedule pipeline, so no variable could make the stale row do the work its
description promises.

### The handoff gave up 40 seconds into a 14-minute outage

`17439` (`steward-review`) and `17440` (`kit:janitor-review`) ran at 07:19:51 and 07:19:59, three
manual schedule triggers. Both died the same way:

```text
steward-daily getByName: attempt 1/3 failed status=503; retrying in 10s
steward-daily getByName: attempt 2/3 failed status=503; retrying in 30s
RuntimeHttpError: GET session agency-steward-2026-11-13 failed: 503 no available server
ERROR: Job failed: exit status 1        (07:28:07, 17440 at 07:29:31)
```

The runtime was not coming back in 40 seconds. Its own project's record brackets the outage: rig's
scheduled `17427` deployed the runtime at 07:13:54 and reported the deploy green at 07:15:28, its
`wait` then failed over 190 s (07:16:30 → 07:19:40), nothing served, and service only returned when
rig's next scheduled deploy started at 07:28:45 and proved fresh at 07:29:33. About fourteen minutes
with no endpoint.

Neither job got a second chance. The retry lives inside the one job, the pipeline declares no retry,
and the commands exit `1` whether the runtime refused the request or was simply not there. Two days
earlier the same shape cost nothing only because the retries happened to land between two 503s.

## Solution

A schedule that has nothing to run is removed instead of deploying production, and a scheduled
handoff is retried for as long as the rollout it runs beside, then fails as itself.

After this, a human re-running a schedule during a runtime rollout gets the work done or a named
refusal, and a green 07:03 pipeline means the janitor's work ran.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: two small, well-separated changes in the maintenance lane; each is proven by this
  week's pipelines, and neither needs a plan to be understood.

## User Stories

1. As the person who reads the group wiki each morning, I want a schedule with no work in it to be
   removed, so a green pipeline is evidence that something ran.
2. As a maintainer, I want reconciliation to leave exactly the schedules a lane owns, so a row from an
   older bootstrap cannot deploy production for a week unnoticed.
3. As the steward, the janitor or the guardian, I want my nightly handoff to survive a runtime
   rollout, so one bad minute at 07:15 does not cost the day's review.
4. As the person on call, I want a handoff that still cannot reach the runtime to be retried by the
   pipeline and then to fail as itself, so a lost night is visible and a refused credential is never
   retried.

## Implementation Decisions

**Ownership is the gate variable, not the description.** The reconciler for a lane identifies its
schedules by the variable that lane's job reads on a schedule — the janitor lane owns
`KIT_RUN_JANITOR`, the guardian `KIT_RUN_GUARDIAN`, the webhook refresh its own. Any schedule
carrying that variable that is not the one the config names is a leftover, and is deleted. The line
that reports a deletion names the id, the description and the variable, so the next reader can see
what was removed and why. A schedule that carries no recognised gate variable is left alone and
reported, because deleting rows nobody can attribute is how a reconciler becomes dangerous.

**A schedule whose pipeline would run none of its lane's jobs is a defect, not a green.** The
config for each lane already states the variable and the cron; it gains the job name the variable
gates. Reconcile fails when it would leave a schedule whose gate no job consumes, so the next
bootstrap change that renames a job cannot leave a deploying no-op behind.

**The dispatch budget brackets a rollout.** The handoff is retried over roughly five minutes
rather than forty seconds: a capped, jittered series (about 10 s, 30 s, 60 s, 120 s, with equal
jitter) instead of two fixed sleeps. The read after a failed call stays the only new request, as
today. Jitter matters because the three lanes wake on the same clock against the same runtime.

**A lost handoff is retried by the pipeline, and only a lost one.** When the failure leaves the
handoff provably undone — the first read failed, or the read-back found no session under that name —
the command exits `75` (`EX_TEMPFAIL`) and the three daily jobs declare `retry: exit_codes: [75]`
with `max: 2`. A refusal (`401`, `403`, `404`) keeps exiting `1` and is never retried, because a
credential problem must reach a person on its first answer. An unconfirmed handoff where a working
session does exist keeps today's behaviour: a result, not an error.

**Nothing is re-dispatched twice.** A retried job's first action is the same read of the same session
name, so an attempt whose predecessor did create the session finds it working and exits without
prompting again. The name was already the idempotency key; this makes the retry use it.

## Testing Decisions

Three seams, all existing. Schedule selection is a pure function over a list of schedules, tested
without HTTP: a list holding the owned row plus a leftover with the same gate variable keeps one and
deletes the other, and a list holding a schedule with an unknown variable deletes nothing. The
dispatch retry already takes an injected sleep, so a test asserts the delays it asks for, that the
series is capped, that jitter stays inside its bounds, and that the total spans the advertised
budget. The error-to-exit-code mapping is a small function over the read-back outcomes, tested on
the three answers that matter: refused, verified, unconfirmed-and-nothing-there.

Prior art: the existing schedule reconciler tests, the existing dispatch-retry tests, and the
read-back tests in the daily-dispatch suite. No new integration test.

## Out of Scope

- `publish-agents` dying past the 4 MB log cap with no verdict in the trace (11-12 `17390`, 11-13
  `17529`). Specified in `!208`, which was merged on 11-12 and never split, so nothing shipped. Not
  re-filed here: it is a separate lane and a separate cause.
- `kit:check-agent-access`, which has never run: it is manual on every pipeline and no successful job
  exists in the last hundred. Worth its own item once someone decides whether the answer is a
  schedule or deletion.
- The integration suite's 900 s waits on live agents (`17461`, `17517`), and their missing cause.
- Rig's own scheduled `deploy` reporting success at 07:15:28 while nothing served until 07:29:33.
  That is `slopkit/rig`'s lane, and the record there should come from there.
- The two-schedules-a-night question (`17413` at 00:21 and `17414` at 02:03) — still open with the
  human.

## Further Notes

A rejected alternative for the last item above: making the retry window long enough to cover the
whole fourteen-minute outage. Fourteen minutes is not a rollout, it is a deploy that left nothing
serving, and a job that waits a quarter of an hour for a broken pod teaches nobody anything. The
budget covers a rollout; the pipeline retry and the exit code are what cover the rest.

The stale row can be deleted today by a human (schedules → id 18 → delete) or by re-running the
janitor reconcile job once. The fix here is that the next older bootstrap cannot leave one behind.
