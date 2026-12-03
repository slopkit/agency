# Research: a dispatch is not the work

Gathered 2026-11-29 for the steward spec *A run that answers and does nothing is prompted again,
not waited on*. Every claim below is quoted from the page that owns it.

## RFC 9110 §15.3.3 — `202 Accepted`

<https://www.rfc-editor.org/rfc/rfc9110.txt> (fetched 2026-11-29, `200`)

> The 202 (Accepted) status code indicates that the request has been accepted for processing, but
> the processing has not been completed. The request might or might not eventually be acted upon,
> as it might be disallowed when processing actually takes place. There is no facility in HTTP for
> re-sending a status code from an asynchronous operation.

> The 202 response is intentionally noncommittal.

Why it matters here: `verdict=accepted` is exactly this status in prose. The Standard says the
acceptance carries no promise about the work, and no later status can arrive on its own. The
dispatch job's line is therefore a receipt, and the repository already says so about itself.

## Temporal — activity heartbeats and the heartbeat timeout

<https://raw.githubusercontent.com/temporalio/documentation/main/docs/encyclopedia/detecting-activity-failures.mdx>
(fetched 2026-11-29, `200`; rendered at
<https://docs.temporal.io/encyclopedia/detecting-activity-failures>)

> Heartbeating is best thought about not in terms of time, but in terms of "How do you know you are
> making progress?"

> A Heartbeat Timeout is the maximum time between Activity Heartbeats.

> If this timeout is reached, the Activity Task fails and a retry occurs if a Retry Policy
> dictates it.

> Your Activity Execution is long-running, and you need to verify whether the Worker that is
> processing your Activity is still alive and has not run out of memory or silently crashed.

> For long-running Activities, we recommend using a relatively short Heartbeat Timeout and a
> frequent Heartbeat. That way if a Worker fails it can be handled in a timely manner.

Why it matters here: the durable-workflow answer to "accepted, then silent" is a liveness signal
that the work itself emits, and a bounded window that turns silence into a retry. A Rig session's
tool calls are that signal; the page is the artifact. A run that starts and stops without any of it
is the "silently crashed" case, and the retry is Temporal's, not a longer wait.

## Kubernetes — liveness probes

<https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/> (fetched
2026-11-29, `200`)

> Liveness probes determine when to restart a container. For example, liveness probes could catch a
> deadlock, where an application is running, but unable to make progress. Restarting a container in
> such a state can help to make the application more available despite bugs.

Why it matters here: the exact shape of the 11-25 and 11-28 sessions — alive, answered once, no
progress — is what a liveness probe exists to catch. Readiness (is the page there yet?) and
liveness (is the run still making progress?) are different questions, and the nightly only asks the
first.

## Anthropic — Building effective agents

<https://www.anthropic.com/research/building-effective-agents> (fetched 2026-11-29, `200`)

> During execution, it's crucial for the agents to gain "ground truth" from the environment at each
> step (such as tool call results or code execution) to assess its progress.

Why it matters here: progress in an agent run is defined by what came back from the environment. A
turn with zero tool calls gained no ground truth, so "it answered" cannot be evidence of work — and
the reverse also holds: a turn that wrote the page is evidence, which is why the guard is worth
keeping.

## What the repository already decided

- [`src/runtime/daily-session.ts`](../../../src/runtime/daily-session.ts): the dispatch verdict is
  "a verdict about the turn starting, never about the work the turn produces".
- [`scripts/assert-steward-page.ts`](../../../scripts/assert-steward-page.ts): the page is the
  proof, and `after_script` cannot fail a job, so the proof is a job.
- `AGENTS.md` § "A silent wake is not silence": the relay re-dispatches a silent wake exactly once
  with the same prompt. This spec applies that decision to the daily lane instead of inventing a
  second recovery policy.
