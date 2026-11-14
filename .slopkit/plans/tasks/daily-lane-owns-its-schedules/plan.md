---
title: A daily lane owns its schedules, and a handoff outlasts a rollout
status: "status::draft"
kind: task
spec: steward-the-morning-that-deployed-for-nothing
source_mr_iid: 221
split_from_mr_iid: 221
mr_iid: 224
---
# A daily lane owns its schedules, and a handoff outlasts a rollout

**Outcome:** a morning schedule with no work in it is deleted instead of deploying production, a
reconcile run leaves exactly the schedules its lane owns, and a nightly handoff keeps asking through
a runtime rollout — or fails as a named refusal the pipeline retries once and then reports.
**Spec:** `.slopkit/specs/steward-the-morning-that-deployed-for-nothing/SPEC.md`.

## Problem and evidence

Two faults, both from pipelines in the week of 11-12.

**A schedule with no job in it deploys production.** `slopkit/agency` carries two schedules on the 07
hour: `id=18 Daily janitor survey (kit:janitor-survey)` with an empty variable list, created by an
older bootstrap, and `id=20 Daily janitor review (kit:janitor-review)` with `KIT_RUN_JANITOR=1`.
Pipelines `17224` and `17426` ran `[deploy, wait]` and nothing else, so `relay.slopkit.dev` was rolled
out on an unchanged commit one minute before the pipeline that does the real work rolled it again; on
11-12 the janitor session was dispatched at 07:04:09, between the two rollouts. The survey job cannot
run on a schedule at all — its rules admit only a default-branch, non-schedule pipeline — so the row
can never do the work its description promises.

Reconciliation cannot see it. `scripts/pipeline-schedule.ts`'s `selectSchedules` keeps rows whose
description equals the lane's own string and deletes the *rest of that same string*; a differently
worded row is neither duplicate nor leftover. The row carries no variables, so nothing about it states
which lane it belongs to, and the list endpoint does not return variables anyway — a variable-keyed
rule would need a detail read per schedule and would still leave the culprit.

**A handoff gave up 40 seconds into a 14-minute outage.** `17439` (`steward-review`) and `17440`
(`kit:janitor-review`) started at 07:19:51 and 07:19:59 and both died the same way: `getByName` attempt
1/3 `503`, attempt 2/3 `503`, `RuntimeHttpError: GET session … failed: 503 no available server`, `exit
status 1` at 07:28:07 / 07:29:31. The runtime came back at 07:29:33. `src/runtime/dispatch-retry.ts`
allows three calls with 10 s and 30 s waits; no daily job declares a pipeline retry; and every failure
leaves through the same `process.exit(1)`. In `src/runtime/daily-session.ts`, the `rejected()` builder
and the `unconfirmed()` builder both throw `DispatchUnconfirmedError`, so the class a CLI sees cannot
tell "the runtime refused the credential" from "the runtime was not there" — only the sentence differs,
and a sentence is not something a pipeline can retry on.

## In scope

**Schedules.**

- One catalog of the daily jobs this repo runs on a schedule, and each lane naming its own description,
  cron, gate variable and the job names it owns.
- A schedule is attributed by the `kit:` job name inside its description:
  - the lane's exact description: its row, reconciled as today (created if absent, gate variable
    re-asserted);
  - a different description naming a job this lane owns: a leftover, deleted, with one line naming its
    id, description, job and gate variable — or `gate=none` when the row has none;
  - a description naming another lane's job: untouched and unmentioned;
  - a description naming a `kit:` job no lane owns: the reconcile fails, naming the schedule id;
  - a description naming no `kit:` job: untouched and silent.
- The catalog checked against the CI config it describes — both the template and this project's own
  config — so a renamed or dropped scheduled job is a failing test rather than a lane that quietly
  stops owning its row.
- The live leftover in `slopkit/agency` removed once, as part of this change, by playing the janitor
  reconcile job on a default-branch pipeline after merge; its own output line is the record.

**Handoff.**

- Six calls instead of three: waits of 10, 30, 60, 120 and 180 seconds, each jittered uniformly inside
  its upper half (5–10, 15–30, 30–60, 60–120, 90–180), so the wait totals between 3:20 and 6:40 and
  averages 5:00.
- The dispatch failure a CLI sees distinguishes *refused* (`401`, `403`, `404`, any answer about the
  request itself) from *unconfirmed* (the read-back found no working session, or an error carried no
  status at all). The read-after-failure stays the only new request.
- An unconfirmed handoff exits `75` (`EX_TEMPFAIL`); a refusal exits `1`.
- The three scheduled jobs that dispatch a session — `kit:janitor-review`, `kit:guardian-review`,
  `steward-review` — retry exit `75` twice and carry no `when` retry list.
- An unconfirmed handoff whose read-back finds a working session stays a result, not an error.

## Out of scope

- `kit:refresh-webhooks`. It runs `reconcile-project-hooks.ts` and makes no runtime call, so `75` can
  never occur there. It keeps its `runner_system_failure` / `stuck_or_timeout_failure` retry and gains
  no `exit_codes` — this corrects the earlier draft of this plan, which listed it as a handoff job.
- Other enrolled projects' own orphan rows. The reconciler will delete them on their next
  `kit:ensure-janitor-schedule` run; this plan proves `slopkit/agency`'s removal, not theirs.
- `publish-agents` dying past the 4 MB log cap with no verdict (`!208`, never split).
- `kit:check-agent-access`, which has never run.
- The integration suite's 900 s waits on live agents.
- Rig's scheduled `deploy` reporting green while nothing served, and its failing `wait` — that lives in
  `slopkit/rig`.
- Making the survey runnable from a schedule; the fix is to stop pretending a schedule exists for it.
- The two-schedules-a-night question, still open with the human.

## Risks and unknowns

- **The series and the attempt count can disagree.** `withDispatchRetry` defaults `attempts` to 3 and
  guards on `DELAYS_MS.length` separately, so extending the delay series while leaving the default
  alone truncates the budget back to forty seconds and every new acceptance criterion still looks
  implemented. The check: a test that calls the wrapper with no options and counts six calls, plus one
  that fails if the number of waits differs from `calls - 1`.
- **Jitter is not testable by equality.** The check: assert every wait inside its own bounds and the
  total inside 3:20–6:40. If a reader needs exact values, the fallback is to inject the source of
  randomness, as the sleep already is — production stays jittered.
- **The budget is per call series, not per job.** A run whose first read succeeds but whose `list` or
  read-back exhausts its series spends several of them; with the pipeline retry that is up to three
  job attempts. The typical defect — a first read meeting a rollout — is one series, and the retry log's
  prefix already names which call was waiting. The check: a test asserting the series is bounded per
  call and the log line keeps naming the call.
- **A config error must not become `75`.** `assertJanitorConfigured` throws a missing `KIT_TOKEN_JANITOR`
  as a plain error today. If the mapping is written as "anything the dispatcher catches is unconfirmed",
  a missing credential retries three times and delays the person who could fix it. The check: a case for
  a plain error asserting exit `1` and no pipeline retry.
- **Deletion is irreversible, and mis-attribution would reach another lane.** A widened rule that
  deleted every row naming any `kit:` job would take another lane's cron on a shared minute. The check:
  the "another lane's job is untouched" and "unowned `kit:` name fails" cases, and a `--dry-run` pass
  before the real reconcile run so the deletion is seen before it happens.
- **The catalog can drift from the config it describes.** The scheduled jobs live in two places —
  `templates/gitlab-ci/agentic.yml` for child projects and `.gitlab-ci.yml` for `steward-review` and this
  project's own maintenance jobs. A test that reads only one of them leaves half the surface unowned.
  The check reads both, and states explicitly that the agency-local maintenance jobs (`cleanup-projects`,
  `default-branch`, `kit:assert-secrets`) name no `kit:` job and are therefore not this reconcile's.
- **`retry: when` and `retry: exit_codes` cannot coexist.** A job that keeps a `when` list silently
  loses the new retry. The check asserts `exit_codes: [75]`, `max: 2` and the absence of `when` in each
  handoff job's own block.
- **The merge does not fix the morning.** Until the reconcile job is played, every 07:03 keeps deploying
  production for nothing. The proof is that run's output line, not the green pipeline.

## Dependencies

None. Both halves are independent of each other and of other open work in the lane.

One delivery fact, not a blocker: the template changes reach child projects on their next `agency_ref`
bump, while `slopkit/agency` includes the template at `ref: main` and picks them up at merge;
`steward-review` lives in this project's own config and takes effect at merge too.

## Approach

Ownership lives in a catalog beside the existing schedule helper: for each daily lane, its description,
cron, gate variable, and the job names it owns, with each `ensure-*-schedule` script declaring only its
own facts and reading the rest from there. Attribution is a pure function over what the list endpoint
returns — id and description — plus the catalog, so it is tested without HTTP and reconcile stays one
list call per lane. The reconcile deletes only rows naming one of *its own* job names and raises the id
of an unattributable `kit:` row, because a red is how a leftover reaches a person instead of a green
that hides it.

Rejected: keying ownership on the gate variable. It reads tidier, it costs a detail read per schedule,
and it would have left the row that caused this in place.

On the dispatch side the delay series grows and jitter is drawn where the delay is chosen, with the
call budget derived from the series rather than declared twice. The unconfirmed error gains the
distinction the CLI needs as a kind, not as another sentence in the message, and one small mapping from
a dispatch error to a process exit code sits next to `reportDispatchError` so the three CLIs share it
instead of each deciding. The jobs then declare the exit-code retry in whichever config defines them.

Rejected: extending the budget to cover the whole fourteen minutes. Fourteen minutes is not a rollout;
the pipeline retry and the exit code are what cover beyond one.

## Acceptance criteria

**Schedules.**

- A reconcile run on a lane whose row carries its exact description and gate variable leaves one
  schedule and reports it present.
- A reconcile run that meets a second row naming one of its own jobs under a different description
  deletes it and prints one line naming the id, the description, the job and the gate variable, or
  `gate=none` when the row has none.
- A reconcile run that meets a row naming another lane's job changes nothing and says nothing about it.
- A reconcile run that meets a row naming a `kit:` job no lane owns fails, naming the schedule id.
- A reconcile run that meets a row naming no `kit:` job leaves it in place and does not fail.
- A lane whose scheduled job no longer exists in the CI config fails the check that pairs catalog and
  config, naming the job.
- After the post-merge reconcile run, the 07:03 survey schedule no longer exists and the run's output
  line is the record of its deletion.

**Handoff.**

- A scheduled handoff whose first read meets a runtime rollout keeps asking for between 3:20 and 6:40
  before it gives up, instead of forty seconds.
- A handoff whose read never answered, or whose read-back found no session, exits `75`.
- A handoff answered `401`, `403` or `404` exits `1`, is not retried by the pipeline, and says the
  runtime refused the request.
- A handoff that fails on a missing janitor token exits `1` and is not retried.
- A handoff whose prompt or create threw but whose session reads back working is reported as a result,
  not a failure.
- A daily handoff job that exits `75` is retried by the pipeline twice at most, and the retried attempt
  finds the earlier attempt's session rather than creating a second one.
- `kit:janitor-review`, `kit:guardian-review` and `steward-review` carry the exit-code retry, and none
  of them carries a `when` retry list.
- `kit:refresh-webhooks` keeps its `when` retry, carries no `exit_codes`, and no job declares both.

## Proof

- `npm test` — attribution over the list endpoint's shape: owned row kept, leftover in the same lane
  deleted, empty-variable leftover attributed by name, another lane's job untouched, unowned `kit:` name
  failing, non-`kit:` row silent. Production reads the same shape, so the fixture is the endpoint.
- `npm test` — the catalog against both CI config files: every job run on a schedule appears in exactly
  one lane, and the agency-local maintenance jobs are explicitly not this reconcile's.
- `npm test` — the retry series with the existing injected sleep: six calls by default, the five waits
  inside their bounds, the total inside 3:20–6:40, and the series length matching the call count.
- `npm test` — error to exit code over refused, verified-working, unconfirmed-and-lost, no-answer, and a
  plain configuration error.
- `npm test` — each handoff job's own CI block carries `exit_codes: [75]` and `max: 2` with no `when`,
  and `kit:refresh-webhooks` the reverse.
- Played `kit:ensure-janitor-schedule` on `main` after merge, quoted from the job log: the
  `deleted leftover janitor schedule id=…` line and the present line for the lane's own row, preceded by
  a `--dry-run` run showing the same set. Then the project's schedule list, with no 07:03 survey row and
  no `[deploy, wait]`-only pipeline the next morning.
- The next handoff that meets an unhealthy runtime shows attempt 1 with exit `75` and the pipeline's
  automatic retry, quoted with its pipeline id; if the runtime stays healthy, the same evidence from a
  deliberately stopped runtime and its pipeline is the fallback.

## Open decisions

None blocking. The spec's open question — whether the two 07:03 schedules were ever meant to exist —
does not change this work: the survey row cannot run its job on a schedule, so deleting it is correct
either way.
