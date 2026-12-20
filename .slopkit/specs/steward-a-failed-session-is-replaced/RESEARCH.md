# Research: replacing a failed daily session

Fetched 2026-12-20 for `SPEC.md` in this directory. Claims are quoted from the page that owns them.
Discovery came from Brave searches for retry policy, non-retryable failures and durable execution;
the local evidence is from this checkout, GitLab job traces and the runtime's answer on 19 December.

## Temporal, failures

<https://docs.temporal.io/references/failures>

> An error in a Workflow causes either a Workflow Task Failure or a Workflow Execution Failure. A
> Workflow Task Failure retries the Workflow Task. A Workflow Execution Failure closes the Workflow
> Execution with a Failed status.

> Throw an Application Failure in a Workflow to fail the Workflow Execution. The Workflow Execution
> moves to the Failed state, and the Temporal Service makes no more attempts to progress it.

Read against this project: a session the runtime reports `failed` is closed, not paused between
turns. Sending it another prompt is an attempt to progress a failed execution; the runtime answered
`409 session ... is failed` on 19 December, the same answer.

## Temporal, non-retryable errors

<https://docs.temporal.io/design-patterns/non-retryable-errors>

> Temporal retries all Activity failures by default. For transient infrastructure errors such as
> network timeouts or service restarts, this is the right behavior. But some failures are
> permanent: no amount of retrying will fix them. Retrying a permanent failure wastes time and
> resources.

> Use this for failures where the root cause is structural — invalid input, a missing record, an
> authorization problem — where repeating the same call will never produce a different result.

Read against this project: the watch already has a prompt action for a live idle session. Against a
`failed` session that action is permanently refused, so the useful recovery is a different action
(a fresh session with the same inputs), not another attempt of the same one.

## Temporal, retry policies

<https://docs.temporal.io/encyclopedia/retry-policies>

> Activities are intended for operations that may fail, so having a default Retry Policy increases
> the likelihood that they will ultimately complete successfully, even if the initial attempt
> failed. On the other hand, a Workflow Definition must be deterministic to support replay, and
> failure-prone or non-deterministic operations (API calls, LLM invocations, etc.) should be placed
> in Activities, which have built-in retry support.

Read against this project: the create call that starts an agent session is the failure-prone
operation. Its replacement is a new execution with the same deterministic day name, bounded once,
not an unbounded retry of the failed execution.

## Anthropic, building effective agents

<https://www.anthropic.com/research/building-effective-agents>

> During execution, it's crucial for the agents to gain "ground truth" from the environment at each
> step (such as tool call results or code execution) to assess their progress.

> When building applications with LLMs, we recommend finding the simplest solution possible, and
> only increasing complexity when needed.

Read against this project: the runtime's status is the ground truth about whether the session can
take another prompt. The existing watch already reads it every fifteen seconds; the simplest fix is
to act on the status it reads, not to add a second watcher or a new retry loop.

## Local evidence

- [steward-daily.ts](../../../src/cli/steward-daily.ts) says the watch's recovery is "One recovery,
  and it is a prompt: the same session, prompted in place" and treats a session that is not working,
  including `failed`, as that case. It holds only `getByName` and `prompt` in the watch, so it cannot
  create a replacement.
- [daily-session.ts](../../../src/runtime/daily-session.ts) returns `verdict=accepted` when the
  runtime answers a create, and replaces a same-day session that is not live before creating. It
  cannot see a session that fails after create and before the first turn.
- [session.ts](../../../src/runtime/session.ts) defines `LIVE_STATUSES` as `running`, `idle` and
  `creating`, and `isResumableStatus` as `stopped`, `suspended` and `archived`, with the comment
  "`failed` is excluded — there is nothing to wake."
- GitLab job `105211` trace, pipeline `20752`, 2026-12-19: `steward-daily create id=201b7963-afbe-4d19-8f41-14f056b15e9f pruned=1 verdict=accepted` at 02:04:13Z, then
  `watch session=failed name=agency-steward-2026-12-19` at 02:04:33Z and
  `watch prompt=refused session=failed id=201b7963-afbe-4d19-8f41-14f056b15e9f error=session/prompt failed: 409 session 201b7963-afbe-4d19-8f41-14f056b15e9f is failed`.
  It ended `watch page=missing session=failed prompted=0` at 02:16:53Z.
- GitLab job `105212`: `ERROR: MISSING roles/steward/daily/2026-12-19.md (slopkit/kit-memory-flat-wiki answered 404) after 120 attempt(s) (1898s)` at 02:36:18Z. No
  `roles/steward/daily/2026-12-19.md` exists in role memory.

## What this does not settle

- Why the session failed twenty seconds after `create` was accepted. No Rig pod log or event was
  read; the runtime reported only the failed status and the 409 on prompt.
- Whether the guardian, janitor, indexer and documenter-sweep daily lanes ever hit the same shape.
  They do not watch a session or a page, so a failed create there leaves `verdict=accepted` and
  no trace at all; that is a separate change.
