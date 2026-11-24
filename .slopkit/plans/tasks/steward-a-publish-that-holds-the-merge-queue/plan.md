---
title: A job that publishes nothing must not hold the publish lock
status: "status::draft"
kind: task
spec: steward-a-publish-that-holds-the-merge-queue
source_mr_iid: 248
mr_iid: 248
---
# The dry run leaves the publish lock, and every call that can hang names its budget

**Outcome:** a merge request's image dry run runs under its own resource group and never queues behind
a default branch publish, and a `rig` call that wedges ends in a line naming the step, the role and
the budget while someone is still working, instead of an anonymous `job_execution_timeout` two hours
later.
**Spec:** `.slopkit/specs/steward-a-publish-that-holds-the-merge-queue/SPEC.md`, solution items 1 and 2.

## Problem and evidence

Pipeline `#18338`'s `publish-agents` (`90262`) wedged at 16:28:03 after a successful cache sync, on
the line `rig: layer agency: writing card @latest`, and the runner killed it at 7200 s. The next three
jobs started within four seconds of each other: `90316` (merge request `!246`'s dry run) at 18:26:31,
`90373` at 18:27:16, `90429` (the merge of `!245`) at 18:27:52, and each ran until its own 7200 s
timeout. The first two of those are dry runs that finished in 43 s and 33 s once the resource was
free, so the queue bought nothing for them.

The cause is one job keyword. `resource_group` is a single slot per group, and
[`.gitlab-ci.yml`](../../../.gitlab-ci.yml) gives `publish-agents` one job definition that serves both
the ten-role default-branch publish and the merge-request dry run, so `kit-publish` serializes a
read-only build behind a wedged publisher.

Three costs are in that afternoon's record. `!246`'s documenter held a green merge request whose only
non-terminal job was a dry run in `waiting_for_resource`, and asked a human at 17:41:41 because the
merge gate reads `pending` as `pipeline_not_green` with no job named. Two of the three waits produced
no image at all. And a wedged call leaves no verdict of its own: the script prints one intent line
then nothing, so the only failure the job can report is the job timeout, and the read-back that would
say which tag is stale (`scripts/assert-publish-freshness.ts`) never runs.

The script itself is already tested. `src/ci/publish-agents.test.ts` asserts its shape, reads the job's
rules out of the pipeline file, and runs the script against a stub `rig` that logs every call. That is
where both halves of this change are observable.

## In scope

- The default branch publisher keeps the name `publish-agents`, the group `kit-publish`, the 2h job
  timeout, its optional `test-node` need and its path gate. It is the only job on `kit-publish`.
- The merge request run becomes its own job, with its own group `kit-publish-dry-run`, and sets the
  dry-run flag itself. It builds one image, publishes no tag, reads nothing back, and stays fatal.
  It keeps the same path gate and the 2h backstop.
- Every `rig` call that can hang is bounded: the workspace update, the dry-run build, and each role's
  publish call. The bound has a kill grace, so a child that ignores TERM cannot outlive it.
- The script prints the step and the budget before a bounded call starts, and a call that trips the
  bound ends the script's own report: a line naming the step, the role where there is one, and the
  budget, then a non-zero exit. It is not reported as a plain `rig` failure.
- One bounded publish that trips does not stop the loop. The remaining roles still publish, the
  read-back still runs against the run's start, and the summary line and the failed-role line still
  print.
- A healthy run is unchanged: same refs, same tags, same reuse lines, same summary line.
- Each bound is a named default in the script, overridable from the environment so a check can trip it
  in seconds. The dry-run build's budget is shorter than a role publish's, and both sit at least an
  order of magnitude above the 33 to 43 s warm path and below the 2h job timeout.
- No retry inside the script. A wedged call is not cured by repeating it.

## Out of scope

- Why `rig` hangs on `writing card @latest`. That is `slopkit/rig`, and the traces in the spec are the
  report.
- Any change to the merge gate's refusal reasons or to how a role sets status, including naming the
  blocking job in `pipeline_not_green`.
- `allow_failure` on the dry run. It is the only job that builds the developer image, and a broken
  flake would then reach `main` through a green pipeline.
- Raising the job timeout. Both wedges were idle, not slow.
- A red default branch with nobody to own it, and the read-back that never runs when the loop is
  killed. `!236`.
- Bounding the `rig` CLI download or `rig help`. Neither is a `rig` call that has been seen to hang,
  and a network budget belongs in its own change if a trace ever shows one.

## Risks and unknowns

**One base cannot carry either run's rules.** `extends` replaces `rules` and `variables`, it does not
merge them. A base that carries the merge request rule would hand the publisher `RIG_PUBLISH_DRY_RUN`
and make the default branch publish nothing while staying green. The check: the publisher's own block
has no dry-run flag and only the default-branch rule; the dry-run block has the flag and only the
merge-request rule. Fallback: repeat the shared keys in both jobs instead of a base.

**The rule slice reads two jobs as one.** `src/ci/publish-agents.test.ts` slices from `publish-agents:`
to `.test_integration:`, which would contain both new jobs and would pass a dry run that still held
`kit-publish`. The check: each job is read from its own key to the next top-level key, and the group
assertions are made per block. This is already on the test's critical path and is fixed with the
change.

**A bound lost in the pipe.** The publish call already pipes through `tee` to keep `rig`'s stderr. The
script sets `pipefail`, so a bounded call's status survives; a later edit that drops it would turn a
trip into a green publish. The check: the trip test exits non-zero and names the role.

**A bound set too low reds a healthy publish.** The warm path is 21 to 43 s today. The check: the
defaults are printed in the trace and the job's warm run stays under them with a wide margin. The
fallback is the environment override, with no code change.

**A killed publish may already have moved a tag.** The read-back compares timestamps, and on a retry
of the same commit it accepts an older immutable tag as the same image. So a publish killed
mid-write on attempt one could read green on attempt two. This task makes a mid-publish kill more
likely, and it does not widen the hole the job timeout already has. The check: a tripped publish is
red and named in the first run, and this task changes neither the read-back nor the retry rule. The
limit is recorded here and is not fixed here.

**A renamed publisher loses its consumer.** `test-integration-main` needs the job by name, and
`src/ci/fast-gate.test.ts` asserts its optional `test-node` need and its path gate. The check: those
two checks stay green and the default-branch block keeps the name `publish-agents`.

## Dependencies

Nothing has to land first. The work is one change to the pipeline job shape and one change to the
script, and the second is provable without the first.

`docs/checks.md` and `docs/maintenance-checks.md` describe the publish job's path gate and its trace
lines. The documenter updates them after the merge; they are not a reason to hold this change.

`src/ci/publish-agents.test.ts` is the one proof surface. Extending it is expected; a second test file
for the same script would duplicate the stub `rig`.

## Approach

Two jobs over one hidden base, the shape `.test_integration` and `test-integration` already use in this
file. The base carries runner tags, stage, the 2h timeout, the optional `test-node` need and the
script. The publisher adds `resource_group: kit-publish` and the default-branch rule. The dry run adds
`resource_group: kit-publish-dry-run`, the dry-run flag at job level so a retry is still a dry run, and
the merge-request rule. Both rules share one anchor for the path list, so the two gates cannot drift
apart.

Rejected: one job with a group built from a rule variable, because the docs do not promise the
variable is visible when the group resolves and an empty suffix silently restores the shared lock.

The bound lives in the script, not in `timeout:` alone, because the job timeout is exactly the
anonymous verdict this change removes. One helper wraps a call, prints the step and budget, separates
a budget trip (exit 124 or the kill grace's 137) from a `rig` failure, and kills after the grace. The
budgets are read once from the environment with defaults, which is also what lets a check trip one in
seconds instead of minutes.

## Acceptance criteria

- A merge request that changes image inputs runs a dry run under `kit-publish-dry-run`. It builds the
  developer image, publishes no tag, and runs no read-back. A failed build still reds the pipeline.
- On such a merge request, no job waits on `kit-publish`. A publisher wedged there does not delay the
  dry run, and a pipeline whose other checks have passed reaches a terminal state without waiting for
  the publisher to release its group.
- A push to the default branch still runs `publish-agents` under `kit-publish`, needs `test-node`
  optionally, keeps its path gate and its 2h timeout, and is the only job on that group.
- A `rig` call that outlives its budget ends with a line naming the step, the role where the call has
  one, and the budget, and the job exits non-zero on the script's own terms rather than at
  `job_execution_timeout`. A child that ignores TERM is still gone before the job moves on.
- One role's tripped publish leaves the other roles publishing, leaves the read-back running against
  the run's start, and leaves the summary line and the failed-role line naming the role.
- A healthy run publishes the same refs and tags, prints the same reuse and warning lines, and ends
  with the same summary line as before.
- The dry-run build's budget is shorter than a role publish's, and both are at least ten times the
  worst warm run observed.

## Proof

- `npm test -- src/ci/publish-agents.test.ts`. The existing cases stay green: the role list comes from
  `agents/`, publishes are named with both tags, layer reuse is read back, failures are collected, and
  the read-back runs after the loop. New cases:
  - the publisher block holds `kit-publish` and no other group; the dry-run block holds
    `kit-publish-dry-run`; neither block contains the other's group, the other's rule, or the dry-run
    flag it should not have;
  - a full run against the stub `rig` makes the same calls and prints the same summary as today, so
    the wrappers changed no call;
  - a run with the flag set and a stub build that sleeps past a shortened build budget prints the named
    step line, exits non-zero, and logs no publish and no read-back;
  - a run where one role's publish sleeps past a shortened publish budget prints the named role and
    budget, continues through the remaining roles, still logs the read-back, exits 1, and names the
    role in the summary;
  - a stub that traps TERM and keeps running is gone within the kill grace, so the grace is proven by
    the run's duration rather than by a text match.
- `npm run check:types` and `npm run lint`, because the script's test file is strip-types code.
- This merge request's own pipeline. The diff touches `scripts/**` and `src/**`, so the path gate
  schedules the dry run. The execution notes carry the job name, its resource group, and the absence of
  a `publish-agents` job on the merge request pipeline.
- The first default-branch publish after the merge. Its trace shows `publish-agents` on `kit-publish`,
  the printed bound lines, and an unchanged summary. A merge request pipeline before it shows the dry
  run on `kit-publish-dry-run`.

## Open decisions

None. The developer picks the minutes within the stated ordering and margin.
