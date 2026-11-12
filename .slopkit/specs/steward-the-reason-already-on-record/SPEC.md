---
mr_iid: 208
---
# The reason is already on record, and the job that fails does not print it

Steward review, 2026-11-12 (pipeline `17291`, scheduled 11:56). Last night's 02:03 run dispatched this
review and never produced one; today's four red `main` jobs each carry a cause that exists in a
database, a registry or a log file somebody already wrote, and none of them says it.

## Problem Statement

### The day's review did not happen, and the only trace is an id in a green job

Pipeline `17197` (02:03:28, sha `447720df`) ran seven maintenance jobs. `steward-review` (`83551`)
finished green in 22.5 s, its last line:

```text
steward-daily create id=6af22a8e-1a52-4a01-bb78-19483eff5833 pruned=0 verdict=accepted
```

`steward-page` (`83552`) then polled for 1830 s and red at 02:34:17: 120 attempts of `attempt N 404
roles/steward/daily/2026-11-12.md`, then one honest sentence that names the page and nothing else —
`ERROR: MISSING roles/steward/daily/2026-11-12.md (slopkit/kit-memory answered 404) after 120
attempt(s) (1824s)`.

The runtime's own tables agree with the page job and not with the dispatch line. For 2026-11-12 the
steward conversation holds no submission, no attempt and no stream row before 12:00:25 — the dispatch
this run is answering. So from 02:04 to 12:00 the day's review did not exist, and the two jobs that
should have said so between them said "accepted" and "404". A person reading `main` at 09:00 would
have seen a green dispatch and a red page guard, with no sentence connecting them.

### Thirty-two turns were refused by the model provider, and GitLab only sees the wait

Today between 08:09:49 and 09:53:31 the runtime recorded 32 submissions that settled with the
provider's own error:

```text
dispatch(sub_ik_41a4dd613e0f9cd1beeba70cccfd143b) failed: 402:
{"message":"Insufficient Balance (request_id: 221cb126-…)", … "code":"invalid_request_error"}
```

They are not stray. Three of them are the scaffolder split the integration suite waits for
(`kit-mr-3347-scaffolder-split`, at 09:05:59, 09:07:46 and 09:07:51), and the suite spent the full
fifteen minutes waiting:

```text
[8] Waiting for scaffolder to open a split MR…
  waiting for scaffolder split MR… 899s
Error: scaffolder split MR timed out after 900000ms
```

That is `test-integration-main` (`83930`, pipeline `17251`) red at 09:20:56 after 960 s, and the same
window touched `kit-mr-3329-developer` (`!195`), `kit-mr-3334` and `kit-mr-3335`. No GitLab surface
carries the word 402: the suite says a split never came, and a wake that lands in that window is
reported as an agent that stayed silent — `!195` carries one at 10:15:17, `"no visible reply within
120s … retried once (prompted the idle session) and stayed silent"`, which is a sentence about
silence written where a sentence about a refused turn belongs.

### Three red publish jobs whose cause is 4 MB past the start

`publish-agents` ran four times today and was red three times: `83871` (08:10:52–08:37:12), `84075`
(10:52:12–11:18:42), `84144` (11:21:40–11:49:46). Each trace ends the same way, four to five minutes
into a 26–28 minute job:

```text
Job's log exceeded limit of 4194304 bytes.
Job execution will continue but no more output will be collected.
```

In `84144` the first 4 MB is 40,594 lines, of which 40,350 (99.4%) are one shape: `rig: cache
<path>.narinfo: uploading (1 540 B)`. The job's own lines — the per-role `publish …`, the layer reuse
warnings, the freshness read-back verdicts and `publish-agents summary:` — are in the missing 80% of
the run, so all three reds are diagnosed only as `script_failure`.

The registry says what the read-back would have said. At the time of writing, with the other nine
roles' `@latest` answering `2026-11-12T11:23:41`–`11:47:26` (the window of run `84144`, started
11:21:40), `agency-operator@latest` answers `08:51:22` — the timestamp written by the one green run of
the morning (`83927`, 08:38–09:04). That reading is a `stale` verdict, which exits 1, which is the
red. The check is right; the job cannot say so. The same run's browser-layer warning, `layer
agent-browser was not reused for developer: this publish wrote a new copy`, explains the 26 minutes
and is also past the cap.

## Solution

Every one of those failures already has a written reason when it becomes visible. The work is to put
that reason where the failure is read: one clause on the MR note instead of "stayed silent", a
fail-fast line in the suite instead of a fifteen-minute wait, a per-role verdict in the first forty
lines of the publish job instead of the fortieth thousand, and a read of the session the dispatch
just created so "accepted" never stands for a run that does not exist.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: three independent reads of records that already exist, each useful alone and each small
  enough that one developer run can hold them.

## User Stories

1. As the person reading a red MR pipeline, I want the suite to say the split session was refused and
   why, so I stop reading a timeout as an agent that did nothing.
2. As the person woken by a silent-wake note, I want it to quote the runtime's own reason when there
   is one, so "stayed silent" cannot cover a provider refusal.
3. As the person who owns `main`, I want a red `publish-agents` to name the role and tag that did not
   move in the first screen, so a 28-minute job can be diagnosed without the trace.
4. As the steward, I want the job that dispatches today's review to fail in seconds when the session
   it created is not there, and the page guard to name that session, so a missing review is a named
   red instead of a green dispatch and half an hour of 404s.

## Implementation Decisions

**One read, three callers.** The submission table the steward's own digest already reads
([`src/tools/core/session-transcripts.ts`](../../../src/tools/core/session-transcripts.ts) selects
`session_key, status, total, last_at` from it and drops the `error` column) becomes a narrow read of
the newest submission for one session key, returning its error text when it has one. The relay's
transcript dependency
([`relay/dispatch.ts`](../../../relay/dispatch.ts) `awaitWakeVerdict` reads stream entries and the
session status only) gains that call; a `silent` verdict with an error becomes a note that says the
runtime refused the turn and quotes it verbatim, one clause, no stack trace. A verdict of `working`
or `visible` is unchanged, and a failed read still stands down rather than posting — the existing rule
for detectors.

**The suite waits on a session, not an empty branch.** The split wait
([`tests/workflow.integration.ts`](../../../tests/workflow.integration.ts) step 8, and the polling
helper in [`src/integration/workflow-wait.ts`](../../../src/integration/workflow-wait.ts)) keeps its
900 s ceiling for a split that is genuinely slow, and ends the wait in seconds when the split
session's newest submission carries an error: the failure sentence names the session and quotes the
reason. A split that has no session yet keeps waiting — absence is not a refusal.

**The publish trace is one line per role.** In
[`scripts/ci-publish-agents.sh`](../../../scripts/ci-publish-agents.sh) rig's output is captured to
the per-role file and no longer teed to the trace. Each role prints one line as it finishes
(`role operator: latest stale (08:51:22), <tag> already-published`), built from the freshness verdicts
the script already computes; a role that fails prints the last twenty lines of its own capture; the
summary line stays. The per-role captures go out as a job artifact so a reader can still get the full
build log. Nothing about what the job publishes, or what makes it red, changes: the same read-back,
the same exit code, the same two tags per role.

**A create is confirmed by a read.** The daily dispatch
([`src/runtime/daily-session.ts`](../../../src/runtime/daily-session.ts) returns `accepted` when the
supervisor answers the create) reads the session back by name before it returns, and reports
`unconfirmed` — the existing `DispatchUnconfirmedError` path, which prints one line and exits 1 —
when the runtime does not hold the session it was just told it created, naming the id and the status
it read. A session that reads `creating` keeps `accepted`: a slow start is not a failure. The page
guard ([`scripts/assert-steward-page.ts`](../../../scripts/assert-steward-page.ts)) computes the day's
session name from the date it already has and prints it in the failure sentence, so the red page job
says whose page it waited for.

Naming: "accepted" keeps meaning "the supervisor took the call", and gains exactly one more
precondition — the session exists. The new verdict is the absence of that precondition, not a new
state.

## Testing Decisions

The relay's silence check and the daily dispatch are both written against a narrow injected client,
so the new behaviour is observed at the existing seam: a fake whose submissions answer with an error,
with nothing, or with a read that throws; and a fake supervisor whose create returns a session that
`getByName` does not. Both belong beside the current silence and dispatch cases, which already assert
the note text and the exit path.

The publish job has no harness today and does not need one: the verdict line is the freshness
function's existing output rendered one role at a time, and the reporting is shell. The check that
matters is the one the job already makes — the tag read-back — so a test would only restate it.

The split wait is observed through the integration suite's own seam, which already fakes the forge
and the waiter; a refused split is one more short-circuit there, alongside the label waits that
already fail fast on an open question.

## Out of Scope

- The provider balance itself, and any retry policy above it. This spec makes a refusal legible; it
  does not make the runtime durable across one.
- Why `chromium` and `agent-browser` are rebuilt on every publish (26 minutes a run). Recorded, not
  fixed here.
- The duplicate maintenance schedules: three `schedule` pipelines inside 87 s on 11-11 and two at
  11:56:21/11:56:39 today, plus extra runs at 05:03, 05:27, 06:03 and 07:03. Noise, not filed.
- Any change to MR status semantics, merge gates, or the round budget.

## Further Notes

The `!195` cap instruction is worth a later, smaller spec. The relay's cap wake
([`src/relay/pipeline-wake.ts`](../../../src/relay/pipeline-wake.ts)) fired at 11:31 on three leading
failures; the developer fixed the harness, `17284` went green at 11:35:38 and the tester
deploy-approved at 11:55:10 — and at 11:56:19 the developer still called `mr_ask_human` with
"Stopping for a decision: the three-red guard fired, but the current head's pipeline is green". A
human merged it by hand three minutes later. The message is an instruction with a precondition and no
way to notice the precondition is gone; that is one string, not one spec.

Sources:

- GitLab Runner's `output_limit` is a per-runner cap in kilobytes, default 4096, and output past it is
  not collected — https://docs.gitlab.com/runner/configuration/advanced-configuration/
- GitLab's own CI/CD limits list the trace cap separately from the runner's
  — https://docs.gitlab.com/administration/cicd/limits/
- A start and a readiness are two observations, not one: a readiness probe exists precisely because a
  started container is not a serving one
  — https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/
- Durable execution treats "confirm it started" and "the result" as separate awaitables
  — https://docs.temporal.io/workflow-execution
- An agent should take ground truth from the environment at each step rather than from its own
  earlier instruction — https://www.anthropic.com/engineering/building-effective-agents
- Long-running agents leave a durable artifact of what the last run did, so the next run can read the
  state instead of inferring it — https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
