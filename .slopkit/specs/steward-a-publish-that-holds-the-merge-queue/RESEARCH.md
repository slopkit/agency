# Research: a lock held by a job that publishes nothing

Read for the 2026-11-23 steward spec (`steward-a-publish-that-holds-the-merge-queue`). Each claim is
quoted from the page that owns it; the local traces it is checked against are in `SPEC.md`.

## What a resource group promises

Source: GitLab Docs, *Pipeline resource groups* (<https://docs.gitlab.com/ci/resource_groups/>)

> By default, pipelines in GitLab CI/CD run concurrently. Concurrency is an important factor to
> improve … Use resource groups to strategically control the concurrency of the jobs for optimizing
> your continuous deployments workflow with safety.

> Add a resource group: You can add only one resource to a resource group.

The concurrency guarantee is stated per group and per process mode, not per job kind:

> If the process mode is set to `unordered`: `deploy-1`, `deploy-2`, and `deploy-3` do not run
> concurrently. There is no guarantee on the job execution order, for example, `deploy-1` could run
> before or after `deploy-3` runs.

> `oldest_first`: When a resource is free, picks the first job from the list of upcoming jobs sorted
> by pipeline ID in ascending order. You want to execute jobs from the oldest pipeline first. Less
> efficient than `unordered` mode, but safer for continuous deployments.

The same wording appears in the source of that page, with the queue states spelled out (GitLab.org /
GitLab, `doc/ci/resource_groups/index.md`,
<https://gitlab.com/gitlab-org/gitlab/-/blob/master/doc/ci/resource_groups/index.md>):

> When a resource is free, it picks the first job from the list of upcoming jobs (`created`,
> `scheduled`, or `waiting_for_resource` state) that are sorted by pipeline ID in ascending order.

What this reads back onto the traces: the group is a single-slot lock with one queue for every job
that names it, whatever the job does with the resource. A merge-request dry run that builds one
image and writes no tag queues in the same slot as the ten-role publish loop, and the order it
queues in is by pipeline id, so an older default-branch publish is served before every newer merge
request waiting behind it. The 2026-11-22 chain (`90262` → `90316` → `90373` → `90429`, each starting
seconds after the previous job ended) is that rule with timestamps.

The docs describe the mechanism as a deployment control: the hazard named is a deploy racing another
deploy. A read-only build is not a deployment.

## What a job timeout does, and does not, tell you

Source: GitLab Docs, *CI/CD YAML syntax reference* (<https://docs.gitlab.com/ci/yaml/>)

> Use `timeout` to configure a timeout for a specific job. If the job runs for longer than the
> timeout, the job fails.

> For jobs that time out: `after_script` commands do not execute by default.

The failure reason the runner records is `job_execution_timeout`, listed on the same page among the
retryable failure kinds ("Retry if the script exceeded the maximum execution time set for the job").
All three of the 7200 s publishes in the window carry exactly that value, which is why the trace ends
in `WARNING: step_script could not run to completion` rather than in a line from the script: the job
that would have printed the read-back (`scripts/assert-publish-freshness.ts`) never got to run. A
budget on the job can therefore only say "two hours passed"; it cannot say which call was stuck.

## What a bound on the call gives you

Source: GNU coreutils manual, *timeout: Run a command with a time limit*
(<https://www.gnu.org/software/coreutils/manual/html_node/timeout-invocation.html>)

> `timeout` runs the given command and kills it if it is still running after the specified time
> interval.

> `--kill-after=duration`: Ensure the monitored command is killed by also sending a `KILL` signal.
> The specified duration starts from the point in time when `timeout` sends the initial signal to
> `command`, i.e., not from the beginning when the command is started.

`--kill-after` matters for this job specifically because the thing that hangs is a child process
inside `rig publish`; a `TERM` that the child ignores would otherwise hold `kit-publish` for the rest
of the job budget, which is the failure mode being fixed. Bounding the call inside the script also
keeps the exit in the script's own hands, so it can name the step before it exits.

## What a resource group cannot be

Source: same YAML reference. `resource_group` is listed once, as a job keyword, and the rules that can
decide a job's attributes are enumerated separately:

> `rules:if` `rules:changes` `rules:exists` `rules:when` `rules:allow_failure` `rules:needs`
> `rules:variables` `rules:interruptible`

There is no `rules:resource_group`, so one job definition cannot carry a group for the default branch
and another for merge requests. The keywords a rule can set are the eight above; everything else,
`resource_group` and `timeout` included, belongs to the job. Two runs that must not share a lock are
therefore two jobs.

The one other route is documented and was rejected: the same page says of `resource_group` that
"CI/CD variables are supported". A group of `kit-publish$DRY_SUFFIX`, with the suffix set by the
merge-request rule's `variables:`, would be one job with two groups if a rule variable is visible when
the group is resolved. The page does not say that it is, and an empty suffix silently restores the
shared lock with nothing in the trace to show it, so the change takes the shape the file can prove.

## What was checked against the local record

- Both wedges stall on the line after a successful cache sync (`rig: cache sync: uploaded 2212,
  skipped 1501` then `rig: layer agency: writing card @latest`), so a cold store is not the cause and
  a longer budget is not the cure.
- The warm path is 33–43 s for a dry run and 21 s for the same `build agency-developer` step, so the
  dry run's own bound can sit an order of magnitude above normal.
- `flake-checks` is not in this picture: `43438e5f` ("ci: give flake-checks two hours", 2026-11-20)
  already raised its budget, and on 2026-11-22 it finished `main`'s pipelines in 40 s and 164 s.
- The publish script is not untested: `src/ci/publish-agents.test.ts` pins the job's rules and runs
  the script against a stub `rig` with a call log, which is where a `timeout` wrapper can be observed
  rather than asserted as text. Its rule slice ends at the next job key, so a second job definition
  under the same name prefix has to be read as its own block.