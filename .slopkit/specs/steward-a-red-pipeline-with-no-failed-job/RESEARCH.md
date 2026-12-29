# Research: a red pipeline with no failed job

Research for the steward spec of 2026-12-29. Sources are primary documentation or the agency's own
records.

## GitLab: commit statuses join an existing pipeline

> "When external systems post commit statuses using the Commits API, GitLab handles these statuses
> by either adding them to existing pipelines or creating new pipelines to contain them."
>
> "GitLab searches for the most recent non-archived CI pipeline for the given commit SHA and ref.
> You can also search directly for a pipeline by including the `pipeline_id` parameter. If GitLab
> finds a suitable pipeline, it appends the new job status to that pipeline. … If no suitable
> pipeline exists, GitLab creates a new pipeline to contain the job. For new pipelines,
> `CI_PIPELINE_SOURCE` is `external`."
>
> "External job statuses appear in an external stage in the pipeline, separate from other GitLab
> CI/CD stages."
>
> "When duplicate pipelines exist for the same commit, external status placement becomes ambiguous.
> GitLab selects the latest pipeline using `newest_first`."

Source: GitLab Docs, *External commit statuses* —
https://docs.gitlab.com/ci/ci_cd_for_external_repos/external_commit_statuses/

> "Set commit pipeline status: Add or update the status of a commit represented by a job in an
> external stage. … Existing pipelines are searched first to append the job to. If no suitable
> pipeline exists, a new pipeline is created with `CI_PIPELINE_SOURCE: external`."
>
> "`pipeline_id` integer … The ID of the pipeline to set status. Use in case of several pipelines
> on the same SHA."

Source: GitLab Docs, *Commits API* —
https://docs.gitlab.com/api/commits/

## What the agency's own records show

Two merge request pipelines `failed` with every job `success`, both on 2026-12-28; they are the only
two `failed` merge request pipelines from 2026-12-15 to 2026-12-29.

- Pipeline `23902` (`!436`, head `9373e8b9`): jobs `agent-docs`, `merge-request-meta`,
  `protector-check`, `test-node`, `kit-publish-dry-run` all `success`, last at 06:37:26; commit
  status `agency/review` `failed` at 06:30:03.510, description "The reviewer requested changes";
  pipeline `failed`, finished 06:37:29. `bot-janitor` note at 06:44:11: "the red pipeline #23902 ran
  the superseded commit 9373e8b9, and all five of its jobs actually finished `success` (GitLab
  marked the pipeline failed 2 s after the last job, no failed job or bridge is reported)".
- Pipeline `23981` (`!417`, head `3d3407e1`): jobs `agent-docs`, `merge-request-meta`,
  `protector-check` all `success` by 09:58:18; commit status `agency/review` `failed` at 10:00:27.294,
  description "The reviewer requested changes"; pipeline `failed`, finished 10:00:46. Webhook
  events for project 102 hook 47: event `107146` at 09:58:27 delivered `success`, event `107154` at
  10:00:59 delivered `failed`.

The commit's status list for `3d3407e1` (GitLab API `/repository/commits/:sha/statuses`) is:
`129640 agency/review pending 09:55:42`, `129641`–`129643` the three jobs `success`, and
`129652 agency/review failed 10:00:27`. So GitLab appended the second verdict to the same pipeline
as the jobs, as the documentation describes.

## What the agency acts on

- The relay's pipeline wake decides on the event's `status === "failed"` and the merge request's
  labels (`decidePipelineWake`), without looking at jobs.
- The consecutive-failure cap is `MAX_CONSECUTIVE_CI_FAILURES = 3` and counts leading `failed`
  pipelines.
- The merge gate reads the merge request's pipelines and refuses `pipeline_not_green` when the
  newest non-skipped one is not `success`.

## Agentic best practice

> "During execution, it's crucial for the agents to gain 'ground truth' from the environment at
> each step (such as tool call results or code execution) to assess its progress."

Source: Anthropic, *Building effective agents* —
https://www.anthropic.com/engineering/building-effective-agents

An agent that iterates on test results as feedback reads a red pipeline as ground truth about the
build. When the red comes from a review verdict and not a job, the feedback says the opposite of
what happened.
