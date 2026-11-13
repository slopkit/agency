---
title: A default-branch push tests the tree it landed on, and a merge request tests its merge
status: "status::draft"
kind: task
spec: steward-the-tree-that-was-never-tested
source_mr_iid: 216
split_from_mr_iid: 216
mr_iid: 217
---
# A default-branch push tests the tree it landed on, and a merge request tests its merge

**Outcome:** `main` compiles again. A non-schedule push to the default branch always runs the fast gate on the tree that push produced, so a markdown merge either confirms `main` still compiles or turns it red. A merge request runs the same gate on the merge with its target branch, so a branch that duplicates a block from the target is red before it lands. And once a day one line names the default branch's head, the job that failed on it, and whether that failure was a superseded deploy or a break.

**Spec:** `.slopkit/specs/steward-the-tree-that-was-never-tested/SPEC.md`, decisions 0 to 3.

## Problem and evidence

`main` is `fcb952f4` and it does not typecheck. `src/agents/shared.ts` declares `castMarker`, `readContext` and `turnContext` twice, at lines 351 to 355 and again at 358 to 362, and nothing else in that commit changed. At split time the duplication is still there on `main`, so the repair in decision 0 is real work and not a repeat of something that already landed.

Pipeline `17411` (push, sha `3bd7a624`) caught it: `test-node` job `85146` failed in 38 s with nine errors on those three names, three parse errors and six `TS2451`. Five minutes later `17412` (push, sha `fcb952f4`, a documenter merge) went green with no `test-node`, no `publish-agents` and no `test-integration-main` in its job list. The job that exists to say so said so: job `85164` printed `scope: source=push from=3bd7a624 to=fcb952f4 files=3 code_paths=0 integration=skipped (no code_changes path in 3 files)`. On a branch pipeline `rules:changes` compares the push with the previous commit on that branch, so a markdown-only merge re-tests nothing and the tree it landed on is never examined. The green commit is the one that stays, and the red one is four and a half hours old with nothing naming it.

The merge that produced `3bd7a624` was green on its own head (`649b3f53`, pipeline `17399`). Both sides added the same three declarations at different places, git joined both additions without a conflict, and the branch-tip pipeline stayed green on a tree that does not exist on `main`. Merged results pipelines are the feature for exactly this and they are Premium, so the fix has to be a step in the job, not a project setting.

The same night produced one red that means nothing. Pipeline `17375`'s `deploy` job `84875` ended `failed_outdated_deployment_job` without starting, because deployment `16287` for the older pipeline `262627dd` ran first and succeeded at 19:38:07. Production was right. The nightly report (`scripts/report-stalled-merges.ts`) reads merge requests, so nothing distinguishes that red from a broken `main`.

## In scope

- `main` typechecks again: the duplicated declarations are declared once and the nine errors are gone.
- A non-schedule push to the default branch runs the fast gate whatever paths it touched. The heavy jobs keep their path gates.
- The fast gate on a merge request pipeline merges its target branch into the checkout first, then installs, then typechecks.
- A conflict fails the job and names the conflicting paths. No resolution is attempted, ours, theirs or otherwise.
- One `default-branch:` line printed by a nightly maintenance job, in the shape the spec gives: head sha, latest pipeline and result, the last red with the failing job name, its error count and its age, and a superseded deploy named as such.
- That report is green whatever it finds, and exits non-zero only when it cannot read the default branch at all.
- The count comes from failed jobs only, under a bounded trace read. An unreadable, expired or oversized trace leaves the job named with no count rather than dropping the line.

## Out of scope

- Making `main` stay green between this merge and the next break. Decision 0 is a repair, not a standing guard.
- Merged results pipelines and merge trains. Premium only on this CE instance, already recorded in the spec so nobody proposes them again.
- Turning off "Prevent outdated deployment jobs". The guard is right, only its name in a report changes.
- Cutting the fast gate's cost by splitting types, lint and tests into parallel jobs.
- `publish-agents`'s log limit and the 29-minute red runs, which belong to `!208`.
- The flaky 5000 ms timeout in `relay/dispatch.test.ts`.
- Why `!204`'s branch could be green while `main` had moved. That is a question about one session, not about the gate.

## Risks and unknowns

The checkout is shallow and the merge needs real common history to be a three-way join rather than a refusal. The check is a job run where the target has moved several commits ahead of the branch's fork point. If the fetch cannot reach a common ancestor the job must fail and say so, because a gate that quietly skips itself is the bug this task exists to fix.

The merge step must run only on merge request pipelines. A default-branch job has no target to merge and a schedule has no push, so a rule that leaks onto either would fail every night. The check is a schedule pipeline and a `main` push after the change, both green.

A red fast gate now stops the production deploy, because `deploy` and `test-integration-main` need `test-node` optionally and it will always run on a non-schedule `main` push. The owner deferred on that coupling rather than vetoing it: the change ships as written, a docs merge waits roughly 40 to 150 s for the gate, and a typecheck failure on `main` blocks that pipeline's deploy instead of shipping. The check is the first docs-only `main` push after this lands, whose log must show `test-node` running before `deploy`.

The tightened merge request gate goes red on every open merge request on the day it lands, since each carries the same duplication. That is why the repair is part of this delivery and why it goes on the branch before the rule and script changes. The check is this task's own pipeline after the first commit, which must be green on the repaired tree.

The nightly line needs a job's trace for the error count, and this repo already has a job whose log limit is its own problem. A report must not inherit that: failed jobs only, a bounded read, and a missing count instead of a missing line. The check is the unreadable-trace case, which the unit tests cover without a live pipeline.

## Dependencies

None. Nothing here waits on another plan, and nothing else in flight touches these behaviours.

The four changes ship in one merge on purpose. The repair is what stops the tightened merge request gate from turning every open merge request red, so splitting them would produce a merge that breaks the gate for everyone until a second one arrives. The task is one work item for that reason, not four.

## Approach

The fast gate keeps its merge request path gate on code paths and drops the path condition for a non-schedule default-branch push. The merge step is a step in that job, not a new job, so the property "the gate tests what will land" lives in one place: fetch the target ref deep enough to join, merge, fail loudly on a conflict, and only then install and typecheck. Installing after the merge means a lockfile change on the target is the lockfile that gets installed.

The nightly line is a small script beside the existing maintenance reports, reading GitLab rather than the pipeline that runs it, so it can name a red that no job in the current pipeline saw. It follows the shape and the exit-code discipline `scripts/report-stalled-merges.ts` already uses, including "green unless the check itself is broken". It wakes nobody, comments on nothing, and writes nothing apart from its own log line. A superseded deploy is read from the deployments API, not inferred from timestamps.

## Acceptance criteria

- A push to the default branch that touches only markdown produces a pipeline in which the fast gate runs and reports a result, and that pipeline goes red when `main` does not compile.
- A merge request whose branch duplicates a block that already exists in its target branch goes red on the fast gate, and the failure names the redeclared symbol.
- A merge request that conflicts with its target goes red and names the conflicting paths, and the job does not install or typecheck a half-merged tree.
- A merge request's fast gate installs the dependencies that the merge produced, so a target-branch lockfile change is respected.
- The default branch's fast gate is green after the repair, and `npm run check:types` passes on `main`.
- `flake-checks`, `publish-agents` and `test-integration-main` still skip on a docs-only default-branch push, and the deploy consumers still describe the fast gate as optional.
- The nightly maintenance prints exactly one `default-branch:` line naming the head sha, the latest pipeline and its result.
- That line names the last red with its pipeline, failing job name, error count and age, and reports a superseded deploy as superseded with the sha production runs.
- The job exits zero whether the line reports success or red, and exits non-zero only when it could not read the default branch.
- A failing job whose trace cannot be read still appears in the line, named, with no count.
- The report runs only on the maintenance schedule, waits for nothing, and never comments on a merge request or wakes an agent.

## Proof

- The suite that parses the CI file asserts the behaviour rather than the YAML shape: no default-branch condition for the fast gate depends on the pushed files, the merge request gate merges its target before it installs, and the deploy consumers still treat the fast gate as optional. Same prior art as the `stalled-merges` job test.
- Unit tests for the report against a stub client: a red head, a head whose only red is a superseded deploy, a trace that cannot be read, and a GitLab that cannot be read. No test drives a live pipeline.
- Two pipeline ids in the merge request: a markdown-only push to `main` whose pipeline ran the fast gate, and a deliberately duplicating branch whose merge request went red on the merged tree. The second one is produced before merging, because the whole subject here is a green that lied.
- `npm run check:types` on the default branch, with the output shown.

## Open decisions

- The bound on the trace read. The developer picks a byte budget and says what it is; the requirement is only that exceeding it costs the count, not the line.
- Whether the report also names a red older than the last one. The spec asks for the last red; a longer history is a separate change if anyone wants it.
