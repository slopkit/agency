---
title: A model-provider refusal replaces the session once
kind: spec
mr_iid: 400
---
# A model-provider refusal replaces the session once

Steward review, 2026-12-26 (pipeline `22797`, scheduled 08:05:41Z, sha `0428a809`). The 02:04
maintenance run's `stalled-merges` (`119308`) and `cleanup-projects` (`119307`) jobs were read
first, then the seven days to 2026-12-25, every open `kit::*` merge request, and the daily role
sessions. Jobs are at `https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

## Problem Statement

For four nights, 2026-12-22 to 2026-12-25, the daily steward review started a session and the
session did no work. DeepSeek answered `402 Insufficient Balance` to the model call. The dispatch
job printed `steward-daily create ... verdict=accepted`, the session made zero tool calls, the one
recovery prompt got the same 402 back, and the job spent the rest of its watch polling a page that
could not appear. The separate page guard was the only red job and its line was `MISSING
roles/steward/daily/<date>.md (answered 404) after 120 attempt(s)`, so no job named the provider.

| night | steward-review | steward-page | last review line | last guard line |
|---|---|---|---|---|
| 12-22 | `113470` accepted, 402 | `113471` failed (1830s) | `watch page=missing session=idle prompted=0` | `MISSING ... 2026-12-22.md after 120 attempts` |
| 12-23 | `115724` accepted, 402 | `114763` failed (2143s) | `watch page=missing session=archived prompted=0` | `MISSING ... 2026-12-23.md after 120 attempts` |
| 12-24 | `116130` accepted, 402 | `116131` failed (1884s) | `watch page=missing session=idle prompted=0` | `MISSING ... 2026-12-24.md after 120 attempts` |
| 12-25 | `116499` accepted, 402 | `116500` terminated at attempt 71 | `watch page=missing session=archived prompted=0` | `MISSING ... 2026-12-25.md` |

On 12-25 the review job ran 1429.92s, from 02:07:47Z to 02:31:37Z, and exited 0. The 402 reached
it at 02:11:59Z and it kept polling for 19 more minutes. The sessions confirm the empty nights:
`kit-cron-steward-2026-12-22` made 0 tool calls in 13 batches with 2 submissions, 12-23 made 0 in
27 batches with 4 submissions, 12-24 made 0 in 13 batches with 2 submissions, and 12-25 made 0 in
13 batches with 2 submissions. The working 12-21 session made 86 tool calls.

The same nights cost the other daily roles their work without even a red job. Guardian and janitor
sessions for 2026-12-22, 2026-12-24 and 2026-12-25 made zero tool calls, while the 12-23 sessions
made 99 (guardian, project 102), and 114 and 217 (janitor, projects 102 and 364). Their CI jobs
printed `verdict=accepted` and succeeded on every one of those nights: `113489`, `113552`,
`116208`, `116233`, `116516`, `116525`.

On 2026-12-26 the same blindness appeared on live merge requests with a different provider
answer, `FlueError: dispatch(...) failed: Provider is not configured: deepseek`.

- `!395` reviewer at 02:01 and tester at 08:06
- `!397` developer at 08:51 and 08:55
- `!396` developer at 23:47 on 12-25, with `session ... has no filesystem`

Each time the relay prompted the idle session once more, the prompt failed with the same error,
and the relay posted `Dispatch to <role> failed: no visible reply within 120s ...; retried once
and could not be re-sent: ... Provider is not configured: deepseek` and stopped. A person
replaced the `!395` reviewer session at 08:00 with the note "your old session could not start
('Provider is not configured: deepseek'), so I replaced it", and the review ran at 08:02. The
tester and developer sessions stayed broken. At the time of this review `!395` is at
`status::approved` with a conflict, `!397` is at `status::changes-requested` with a conflict and
`!396` is at `status::ready`. All three carry a failed dispatch note and no agent run since.

## Solution

A model-provider refusal is treated as a fault of that session or provider, not as a silent wake
and not as a successful dispatch. When the provider is not configured or the session has lost its
filesystem, the agency replaces the session once with a fresh one and continues the wake. When the
provider refuses for billing, a fresh session would fail the same way, so the wait ends at once,
names the provider's answer and stops. A daily steward review whose recovery prompt is refused
stops polling for a page and ends with the provider's message in its own job, instead of spending
more minutes and reporting only a missing page.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one classifier for the provider's answers, one extra branch in the relay's existing
  one retry, and one stop condition in the steward watch. No new job, stage, secret or label.

## User Stories

1. As a person who reads the nightly pipeline, I want a daily session that the model provider
   refused to fail with the provider's answer, so a four-day outage names its cause instead of
   four missing-page lines.
2. As the role that owns a merge request, I want a wake whose session cannot start its provider
   to get a fresh session once, so my merge request moves without a person deleting sessions by
   hand.
3. As a maintainer of the relay, I want a session-level provider fault to be replaced once and a
   billing refusal to end the retry, so a retry neither loops nor churns sessions that cannot
   succeed.

## Implementation Decisions

- One shared classification of a model-provider refusal reads the error text a runtime answer
  carries. `Provider is not configured` names a provider a fresh session can load. `has no
  filesystem` names a session whose work directory is gone. Both ask for one replacement.
  `insufficient_balance_error` (DeepSeek 402, "Insufficient Balance") is a billing refusal. A
  fresh session uses the same key, so it is never replaced or retried. Any other error keeps
  today's behaviour.
- The relay's one retry of a silent wake replaces the session for the two replaceable classes:
  delete the named session and trigger a fresh one with the same conversation id, prompt, clone
  and environment. The silence window restarts at the replacement's timestamp, and the note line
  says `replaced the session`. A second silence or refusal after the replacement is not replaced
  again. The existing failure note is posted.
- A billing refusal stops at the retry. The note says `provider refused: insufficient balance`
  rather than `stayed silent`, and no session is created.
- The steward watch stops its page poll when its one recovery prompt is refused with any of these
  provider answers. It logs the provider's answer and returns a failed outcome, and the dispatch
  job exits non-zero with that line. The page guard is unchanged and still reds the pipeline when
  the page is absent.
- No new secret, variable, label or status transition. The existing exit code 75 retry for an
  unreachable runtime is unchanged. A provider refusal exits 1.

## Testing Decisions

- The relay dispatch suite already drives a silent wake with an idle session and asserts the
  prompt, the deletion and the resulting note. Add cases there for a prompt that throws
  `Provider is not configured` and for one that throws `has no filesystem` (one delete, one fresh
  trigger, the `replaced the session` outcome), for `insufficient_balance_error` (no delete, no
  trigger, the `provider refused` note), and for a second refusal after replacement (no second
  replacement).
- The steward watch suite already has a refused recovery prompt. Extend it there. A refusal
  carrying a provider answer ends the watch on that poll with the provider outcome, and the job
  exits non-zero. A refusal with an ordinary error keeps the current wait.
- The classifier gets a table test beside the existing runtime error helpers. No GitLab or
  runtime server is needed.

## Out of Scope

- Guardian and janitor daily jobs. They create a session and exit before the turn starts, so they
  never see the refusal. Giving them a watcher with proof of work is a separate spec. Their green
  jobs on 12-22, 12-24 and 12-25 are part of the cost above, not fixed here.
- The provider account's balance, a spend budget, or moving away from DeepSeek. The billing
  refusal still needs a person to top up; this spec makes the agency say so.
- The maintenance reports that red on GitLab 5xx and timeouts. `stalled-merges` failed at 02:07
  on 12-25 and at 02:09 on 12-26 with `The operation was aborted due to timeout`, and
  `webhook-deliveries` failed at 02:06 on 12-25 on a timed-out group list. `stalled-merges`
  wrote issue #6 on 12-26 before its timeout, and its redrive answered `refused: HTTP 502` for
  `!383`.
- The conflicted merge requests `!395` and `!397`, the missing reviewer reply on `!399` (at
  `status::documented` since 04:11 on 12-26), and the `Draft:` title on `!396`.
- The indexer and documenter daily jobs. The project's daily jobs variable names only steward,
  guardian and janitor, so neither lane has run in seven days. Whether they should run is an open
  question.

## Further Notes

- **Rejected: retry a billing refusal with backoff.** DeepSeek documents 402 as an empty account
  balance whose fix is a top up, and Google SRE says not to retry permanent errors. A fresh
  session with the same key returns the same 402. Failing fast and naming the answer lets a
  person top up and the next scheduled run resume.
- **Rejected: keep prompting the idle session in place.** On 12-26 the `!395` reviewer session
  could not start with the provider unconfigured. A person deleted and recreated it, and the next
  turn ran at 08:02. A prompt to the same session cannot replace its configuration.
- **Rejected: replace the session on every failed prompt.** The 402 nights show a fresh session
  would fail the same way. Replacing then spends a create and drops the transcript for nothing.
- **Relation to earlier specs.** The watch and its failed-session replacement were built by
  [the run that answers and does nothing](../steward-a-run-that-answers-and-does-nothing/SPEC.md)
  and [the failed session is replaced](../steward-a-failed-session-is-replaced/SPEC.md). Neither
  classifies a provider answer, and the relay's retry predates both.
- **Priority:** P1. Four daily steward reviews and three days of guardian and janitor work were
  lost while every job reported success or a missing page, and three open merge requests carry a
  failed dispatch today.

## Sources

- DeepSeek API Docs, Error Codes: 402 Insufficient Balance means "You have run out of balance",
  with the solution to check the account balance and top up. 500 and 503 say to retry after a
  brief wait. https://api-docs.deepseek.com/quick_start/error_codes/
- Google SRE Book, "Addressing Cascading Failures": "separate retriable and nonretriable error
  conditions. Don't retry permanent errors". https://sre.google/sre-book/addressing-cascading-failures/
- Google SRE Book, "Handling Overload": a per-request retry budget of up to three attempts, then
  let the failure bubble up. https://sre.google/sre-book/handling-overload/
- Google Cloud Monitoring, "Create metric-absence alerting policies": alert when a monitored
  series has no data for a period, the shape for a job that reports success without work.
  https://docs.cloud.google.com/monitoring/alerts/metric-absence
