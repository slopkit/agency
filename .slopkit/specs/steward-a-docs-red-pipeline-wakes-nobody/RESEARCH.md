# Research: who gets told when a merge-blocking event happens

Gathered 2026-11-21 for the steward spec
[`SPEC.md`](SPEC.md). Every claim below is quoted or paraphrased from the page that owns it, fetched
this run.

## The system in this repository is edge-triggered, and one edge is missing

The relay acts on delivered events: an MR note, a `status::*` label change, a pipeline result. It
keeps no reader that re-asks "who owes the next move on this merge request" and acts on the answer.
The nightly lane report asks that question and writes it to an issue, and nothing else consumes the
answer.

Kubernetes' design principles describe the tradeoff and the rule it implies:

> Functionality must be *level-based*, meaning the system must operate correctly given the desired
> state and the current/observed state, regardless of how many intermediate state updates may have
> been missed. Edge-triggered behavior must be just an optimization.
>
> Kubernetes, design proposals archive, `architecture/principles.md`, section "Control logic".
> https://github.com/kubernetes/design-proposals-archive/blob/main/architecture/principles.md

Read against this project: an edge-triggered wake set is allowed, on the condition that missing an
edge cannot strand an object. Here it can. The wake set has no edge for "a docs merge request's
pipeline failed", so that event is dropped and nothing re-reads the state afterwards.

## A failed pipeline blocks the merge unconditionally

GitLab's merge checks include the pipeline, and the setting is not what makes it binding:

> Merge checks include a passing CI/CD pipeline ... A CI/CD pipeline must complete successfully,
> regardless of the project setting.

> GitLab, "Auto-merge", section "Merge checks".
> https://docs.gitlab.com/user/project/merge_requests/auto_merge/

The same page states the project-level rule, "Pipelines must succeed", and that merge request
pipelines take precedence over branch pipelines when both exist
(https://docs.gitlab.com/user/project/merge_requests/auto_merge/). So on `!239` the failed head
pipeline from the documenter's own follow-up commit is enough to hold the merge for as long as it
lasts, whether or not the documenter retries.

GitLab is also explicit that an MR pipeline result is judged on its own:

> the MR pipeline result is marked as unsuccessful if the merge request pipeline fails, independently
> of the branch pipeline result

> GitLab, "Troubleshooting merge request pipelines".
> https://docs.gitlab.com/ci/pipelines/mr_pipeline_troubleshooting/

## The event arrives, so delivery is not the gap

> Pipeline events are triggered when the status of a pipeline changes.

> GitLab, "Webhook events", section "Pipeline events".
> https://docs.gitlab.com/user/project/integrations/webhook_events/

The relay already reads this hook, resolves the merge request from `refs/merge-requests/<iid>/head`,
reads the MR's labels and recent pipelines, and logs a decision line for each event. What failed for
`!239` is the decision: the docs branch returns `docs_mr` before the labelled status is considered.

## A parked step needs a signal addressed to it

Temporal's resumable-activity pattern is the same shape at a smaller scale. When an activity fails
for a reason the workflow cannot fix, the workflow parks and waits, without polling:

> The Workflow parks itself using wait_condition — it consumes no CPU, no polling, no timers. Its
> state is fully persisted in Temporal. An admin notices the problem ... and sends a
> retryWithCorrection Signal ... The Workflow wakes up, applies the correction, and re-executes the
> Activity.

> Temporal, "Resumable Activity (AKA Pause On Failure)".
> https://docs.temporal.io/design-patterns/resumable-activity

The pattern has two halves: durable state so nothing is lost while parked, and a signal that reaches
the party who can unblock. This project has the first half for merge requests, since labels, notes
and pipelines are all durable in GitLab. It is missing the second half for one class of blocked
docs merge requests: the pipeline result is the signal, and no handler is registered for it.

## What this argues for, and what it does not

- Argues for: giving the red outcome the same recipient as the green one, because the same predicate
  already decides who may merge. That is one decision in one pure rule, and it closes the missing
  edge.
- Argues against: adding a polling reconciler to the relay. The level-based reading above says a
  missed edge must not be fatal; it does not say every bot needs its own control loop. The nightly
  lane report is the closest thing to a reader of "who owes the next move", and it is also the
  clearest argument that a reader which cannot wake anyone leaves the stall exactly where it is.
- Does not settle: whether a red docs pipeline should be retried before a role is woken. The existing
  failure wake already sends the role to a judgement call (fix, retry, or ask a person), so this spec
  leaves that decision where it is.

## Sources

- Kubernetes design principles, control logic.
  https://github.com/kubernetes/design-proposals-archive/blob/main/architecture/principles.md
- GitLab, auto-merge and merge checks.
  https://docs.gitlab.com/user/project/merge_requests/auto_merge/
- GitLab, troubleshooting merge request pipelines.
  https://docs.gitlab.com/ci/pipelines/mr_pipeline_troubleshooting/
- GitLab, webhook events, pipeline events.
  https://docs.gitlab.com/user/project/integrations/webhook_events/
- Temporal, resumable activity design pattern.
  https://docs.temporal.io/design-patterns/resumable-activity
