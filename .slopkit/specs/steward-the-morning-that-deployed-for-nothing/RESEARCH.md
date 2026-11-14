# Sources: scheduled handoffs, retry budgets, and readiness

Read for the steward review of 2026-11-14 (pipeline `17582`). Each claim below is quoted from the
source that owns it.

## 1. A retry is a new attempt, not a longer wait, and the pipeline can be told which failures deserve one

GitLab CI/CD reference, `retry` and `retry:exit_codes`
(<https://docs.gitlab.com/ci/yaml/#retry>, fetched 2026-11-14):

> "Use `retry` to configure how many times a job is retried if it fails. If not defined, defaults to
> 0 and jobs do not retry. When a job fails, the job is processed up to two more times, until it
> succeeds or reaches the maximum number of retries. By default, all failure types cause the job to
> be retried. Use `retry:when` or `retry:exit_codes` to select which failures to retry on."

> "`retry:exit_codes` … Introduced in GitLab 16.10 … Generally available in GitLab 17.5. Feature flag
> `ci_retry_on_exit_codes` removed. Use `retry:exit_codes` with `retry:max` to retry jobs for only
> specific failure cases."

This instance answers `GET /api/v4/version` with `18.11.12`, `"enterprise": false`, so
`retry:exit_codes` is available. The consequence for this spec: a handoff that could not reach the
runtime can exit with a code that says so, and the pipeline retries *that*, while a refusal keeps its
own code and is never retried.

## 2. A readiness probe that fails removes the pod from the service, which is what a 503 means

Kubernetes, Pod Lifecycle, container probes
(<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>, fetched 2026-11-14):

> "Readiness probes determine when a container is ready to accept traffic. … If the readiness probe
> returns a failed state, the EndpointSlice controller removes the Pod's IP address from the
> EndpointSlices of all Services that match the Pod."

So `503 no available server` during a rollout is not a mystery code: it is an empty endpoint set.
Nothing in the *client* can distinguish "the pod is coming back in 40 seconds" from "the pod is
coming back in 14 minutes"; only the elapsed attempt does.

## 3. Retry budgets are bounded on purpose, and the bound has to bracket the fault

Google SRE Book, "Handling Overload", §Client-side retries
(<https://sre.google/sre-book/handling-overload/>, fetched 2026-11-14):

> "First, we implement a per-request retry budget of up to three attempts. If a request has already
> failed three times, we let the failure propagate to the next layer in the stack rather than retrying
> indefinitely."

> "Secondly, we implement a per-client retry budget. Each client keeps track of the ratio of requests
> that correspond to retries … layering on the per-client retry budget (a 10% retry ratio) reduces the
> growth to just 1.1x in the general case."

Two lessons the spec uses: the number of attempts is a budget chosen against a known fault, and a
budget smaller than the fault silently converts an outage into lost work.

## 4. Jitter, because the two clients here fail together

AWS Architecture Blog, "Exponential Backoff and Jitter"
(<https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/>, fetched 2026-11-14):

> "The solution isn't to remove backoff. It's to add jitter. Initially, jitter may appear to be a
> counter-intuitive idea: trying to improve the performance of a system by adding randomness."

> "With the case with 100 contending clients, we've reduced our call count by more than half."

The steward, janitor, and guardian dispatches are on the same clock and hit the same runtime, so their
attempts line up to the second today. A jittered series costs nothing and stops the three of them
retrying in lockstep.

## 5. Scheduling and reconciliation are API objects, so ownership has to be explicit

GitLab, Pipeline schedules API
(<https://docs.gitlab.com/api/pipeline_schedules/>, fetched 2026-11-14):

> "`GET /projects/:id/pipeline_schedules` … `POST /projects/:id/pipeline_schedules` … `DELETE
> /projects/:id/pipeline_schedules/:pipeline_schedule_id`"

A schedule is not derived from the YAML. It is a row that a bootstrap created and that stays after
the bootstrap changes, which is why the leftover in this project outlived the script that made it.
The row carries `description` and `variables`, and the current reconciler identifies its own row by
`description` alone.

## 6. The schedule row carries its variables on the detail endpoint, and the leftover carries none

Same API, fetched 2026-11-14 for project `102`:

```text
GET /projects/102/pipeline_schedules          → 5 rows, description and cron, no `variables` key
GET /projects/102/pipeline_schedules/18       → "Daily janitor survey (kit:janitor-survey)", cron 0 7 * * *, variables: []
GET /projects/102/pipeline_schedules/20       → "Daily janitor review (kit:janitor-review)", cron 0 7 * * *, variables: [KIT_RUN_JANITOR=1]
GET /projects/102/pipeline_schedules/13       → variables: [KIT_RUN_GUARDIAN=1]
GET /projects/102/pipeline_schedules/12       → variables: [KIT_RUN_WEBHOOK_REFRESH=1]
GET /projects/102/pipeline_schedules/1        → "Daily maintenance (cleanup + steward)", variables: [KIT_RUN_MAINTENANCE=1]
```

Two consequences, both of which the spec depends on:

- The **list** endpoint returns no `variables` at all, so any ownership rule keyed on the gate
  variable needs one detail read per schedule just to decide, while a rule keyed on the description
  needs none.
- The leftover carries **an empty variable list**. A variable-keyed rule would therefore not
  recognise it as its own, and would leave the row that deploys production every morning in place.
  What every daily row does carry, leftover included, is the job name in its description.

## Reproducing the evidence

```bash
GITLAB_HOST=gitlab.techtailors.net
glab api "projects/:id/pipeline_schedules?per_page=100"          # 18 and 20, both `0 7 * * *`
glab api "projects/:id/pipelines/17224/jobs?per_page=50"         # deploy, wait — nothing else
glab api "projects/:id/jobs/85290/trace"                         # steward-review 17439, 503
glab api "projects/slopkit%2Frig/pipelines/17427/jobs"           # deploy green, wait failed
glab api "projects/102/pipeline_schedules"                    # 5 rows, no variables key
glab api "projects/102/pipeline_schedules/18"                 # the leftover: variables []
glab api "projects/102/pipeline_schedules/20"                 # the owned janitor row: KIT_RUN_JANITOR
glab api "projects/102/pipeline_schedules/18/pipelines?per_page=3"   # 16943, 17086, 17224 — every one a deploy
```
