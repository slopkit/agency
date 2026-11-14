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

The project carries five pipeline schedules. Two of them say "janitor" and fire on the same minute:

```text
id=18  Daily janitor survey (kit:janitor-survey)   cron=0 7 * * *   variables=[]
id=20  Daily janitor review (kit:janitor-review)   cron=0 7 * * *   variables=[KIT_RUN_JANITOR=1]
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

Three mechanisms keep it alive. The reconciler identifies its own row by exact description, so
`Daily janitor survey …` and `Daily janitor review …` are two different schedules to it and neither
is a duplicate of the other. The survey row carries **no variables at all**, so nothing about it says
which lane it belongs to. And the survey job cannot run on a schedule at all: its rules admit only a
default-branch, non-schedule pipeline, so no variable could make the row do the work its description
promises — deleting it costs nothing.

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

**Ownership is the job name in the description, not the gate variable.** Every daily schedule here
describes itself as the job it exists to run — `(kit:janitor-review)`, `(kit:janitor-survey)`,
`(kit:guardian-review)`, `(kit:refresh-webhooks)`. That name is the only attribution a leftover
reliably carries: the live row that caused this has an empty variable list, so a rule keyed on
`KIT_RUN_JANITOR` would examine it, find no gate, and leave it deploying. The agency therefore keeps
one catalog of its daily jobs, and each lane's config names its own description, cron and job names.
A schedule is attributed by name against the whole catalog:

- the exact description this lane names: the row to reconcile;
- a description naming a job this lane owns, but anything else: a leftover, deleted, with a line
  naming the id, the description, the job and the gate variable (or `gate=none`);
- a description naming another lane's job: not this lane's business, untouched;
- a description naming a `kit:` job no lane owns: reconcile fails naming the id. A `kit:` prefix is
  this repo's vocabulary, so a name it cannot attribute means a row it should have removed, and a
  red is how a leftover reaches a person instead of a green that hides it;
- a description naming no `kit:` job: untouched and silent. Deleting rows nobody can attribute is how
  a reconciler becomes dangerous.

This also keeps reconcile at one list call per lane: the list endpoint returns descriptions but no
variables, so a variable-keyed rule would need a detail read per schedule to decide anything.

**The catalog is checked against the CI config it describes.** Every job the CI config runs on a
schedule appears in exactly one lane's catalog, so renaming a job fails a test rather than quietly
falling out of ownership and leaving a deploying no-op behind.

**The live leftover is removed as part of this change.** Reconcile jobs are manual on a default-branch
pipeline, so the deletion happens when the janitor reconcile job is run once after merge, and its own
output line is the record: `deleted leftover janitor schedule id=18 …`. Until that run, every morning
keeps deploying production for nothing — so the rollout step belongs to the change, not to a later
tidy-up.

**The dispatch budget brackets a rollout.** The handoff is retried over roughly five minutes rather
than forty seconds: six calls instead of three, with waits of 10, 30, 60, 120 and 180 seconds, each
jittered uniformly in its upper half, so the total wait sits between 3:20 and 6:40 and averages five
minutes. The evidence sets both ends: rig's deploy of the runtime took 94 seconds and its own `wait`
watched for another 190, so a rollout plus its wait fits inside five minutes; fourteen minutes was not
a rollout at all. The read after a failed call stays the only new request, as today. Jitter matters
because the three lanes wake on the same clock against the same runtime.

**A lost handoff is retried by the pipeline, and only a lost one.** When the failure leaves the
handoff provably undone — the session read never answered, the read-back found no session under that
name, or an error carried no status at all, which means nothing said no — the command exits `75`
(`EX_TEMPFAIL`). A refusal (`401`, `403`, `404`, or any other answer about the request itself) keeps
exiting `1` and is never retried, because a credential problem must reach a person on its first
answer. Today both arrive as the same unconfirmed-dispatch error, so that error gains the distinction
the CLI needs: refused versus unconfirmed. An unconfirmed handoff where a working session does exist
keeps today's behaviour: a result, not an error.

**The three daily jobs retry exit code 75 twice.** With a five-minute budget inside the job, two
pipeline retries span about a quarter of an hour of wall clock across three attempts, and each
attempt's first action is the same read of the same session name — so an attempt whose predecessor
did create the session finds it working and does not create a second one. A retried attempt may put
one more turn on a session that is already working; that is a queued turn, not a second dispatch.
GitLab does not allow `retry: when` and `retry: exit_codes` together, so the jobs that gain this form
keep no `when` list.

## Testing Decisions

Four seams, all existing or already pure. Schedule attribution is a pure function over a list of
schedules plus the catalog, tested without HTTP: the owned row and a leftover in the same lane keep
one and delete the other; a row with an empty variable list whose description names an owned job is a
leftover; another lane's job is untouched; an unowned `kit:` name fails; a row naming no job is
neither deleted nor an error. That function's input shape is the list endpoint's, since that is what
production reads. The catalog is asserted against the CI config that gates the jobs.

The dispatch retry already takes an injected sleep: a test asserts the delays it asks for, that the
series is capped, that every jittered wait stays inside its bounds, and that the total spans the
advertised budget. The error-to-exit-code mapping is a small function over the three answers that
matter — refused, verified, unconfirmed-and-nothing-there — and over the no-answer case.

Prior art: the existing schedule reconciler tests, the dispatch-retry tests, the daily-dispatch
read-back tests, and the CI job tests that assert each job's rules. No new integration test: nothing
here can be proven faster by a live agent than by these seams.

## Out of Scope

- `publish-agents` dying past the 4 MB log cap with no verdict in the trace (11-12 `17390`, 11-13
  `17529`). Specified in `!208`, which was merged on 11-12 and never split, so nothing shipped. Not
  re-filed here: it is a separate lane and a separate cause.
- `kit:check-agent-access`, which has never run: it is manual on every pipeline and no successful job
  exists in the last hundred. Worth its own item once someone decides whether the answer is a
  schedule or deletion.
- The integration suite's 900 s waits on live agents (`17461`, `17517`), and their missing cause.
- Rig's own scheduled `deploy` reporting success at 07:15:28 while nothing served until 07:29:33, and
  its `wait` failing over 190 s. That is `slopkit/rig`'s lane, and the record there should come from
  there.
- Making the survey runnable from a schedule. Its rules exclude schedule pipelines on purpose; the
  fix is to stop pretending a schedule exists for it.
- The two-schedules-a-night question (`17413` at 00:21 and `17414` at 02:03) — still open with the
  human.

## Further Notes

Rejected: keying ownership on the gate variable. It reads as the tidier rule and it is the rule that
would have missed this row — the leftover carries no variables, and the list endpoint does not return
variables anyway, so the rule would cost a detail read per schedule and still leave the culprit in
place.

Rejected: making the retry window long enough to cover the whole fourteen-minute outage. Fourteen
minutes is not a rollout, it is a deploy that left nothing serving, and a job that waits a quarter of
an hour for a broken pod teaches nobody anything. The budget covers a rollout; the pipeline retry and
the exit code are what cover the rest.

Open with the human: whether the two 07:03 schedules were meant to exist at all, given that the
janitor review and the survey now share a minute.
