---
title: A protector check stopped by a GitLab 503 runs again by itself
status: "status::draft"
kind: task
spec: steward-a-protector-red-from-a-503
source_mr_iid: 369
split_from_mr_iid: 369
mr_iid: 376
---
# A protector check stopped by a GitLab 503 runs again by itself

**Outcome:** when the protector check job fails because a `git clone` or `git fetch` of pinned code could not get past a GitLab 502 or 503, GitLab runs that job again, up to two times, with no person pressing Retry. A policy finding still ends the first run red.
**Spec:** [SPEC.md](../../../specs/steward-a-protector-red-from-a-503/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 7.

## Problem and evidence

On 2026-12-20 the included `protector:check` job failed 14 times between 13:45 and 16:45 UTC because GitLab answered `502`/`503` to a clone or fetch of a pinned rules pack or backend adapter. Eleven jobs exited `2`, three exited `128`. Every one was a `script_failure`, and the only retry configured for that job covers `runner_system_failure` and `scheduler_failure`, so none was retried.

The merge gate paid for it. `!365` stalled with an open `human::question` asking a person to retry the job; `!366` needed two retried job ids to go green; main pipeline `21696` was green only after a job retried at 16:00. The same 503 failed deploy-pipeline jobs nine times on 12-20, and the deploy jobs retry every `script_failure` because repeating a deploy is safe. A protector finding is not: job `109425` on 12-20 failed with exit status `1` (`Check violations do not match the expected set`), so a retry that also catches exit status `1` would run a real violation three times before the gate reded.

## In scope

- A local job runs the protector check with an exit-code retry of at most two attempts for exit statuses `2` and `128` only, and no `when` list.
- The included component's `protector:check` job is disabled so the component does not run the check a second time, while the component include and its inputs (`stage: check`, `gate: ci`, `version: 540841b1`) stay unchanged.
- The job that runs the check still takes its stage, image, interruptible flag, coverage, variables, script and artifacts from the component's job, and runs under the same five pipeline rules the component job used (merge request, default branch, pipeline, trigger, api) with the `nix` tag.
- The job appears in pipelines under its new name, `protector-check`, and nothing in the repository refers to the old name for it.
- The CI configuration assertions in `src/ci/dispatch-retry-jobs.test.ts` cover both local blocks: the disabled job's rules and absence of a retry, and the running job's retry mapping, the absence of a `when` key, and its references to the component job.

## Out of scope

- Changing the `slopkit/protector/check` component, its retry or its inputs.
- Any other job that fetches from GitLab, and the default pipeline retry.
- The dropped-runner retry the component used to set on this job: GitLab accepts one retry selection, and the spec records this trade.
- The `kit-publish-dry-run` error, the `publish-chromium` 403, the open human questions and stale approvals, and Protector's own adapter cache or policy stack.

## Risks and unknowns

- **GitLab merges an included job's `retry` into a local job of the same name.** A local `protector:check` carrying `exit_codes` lints with both `when` and `exit_codes`, and GitLab silently drops the exit-code retry. Check: lint the merged configuration (`include_merged_yaml`) and confirm the running job has `retry: max: 2, exit_codes: [2, 128]` and no `when` key, while `protector:check` is disabled. Fallback: keep the separate local job and report the linted mapping instead of trying to neutralize `when`.
- **A `!reference` to the overridden `protector:check` may read the local override instead of the included job.** The spec records that the override replaced the rules a reference would read, which is why the five rules are copied locally. Check: the linted merged configuration shows `protector-check` resolving with the component's script, variables and artifacts. Fallback: stop and report the linted output instead of copying the component's script into the repository, which would drift on the next component bump.
- **The job name changes.** Check: search the repository for `protector:check` and confirm only the disabled local block and history mentions remain. Pipeline jobs and traces carry `protector-check`.
- **The file-reading test cannot see the merged include.** It proves the local blocks only; the merged behavior is settled by the CI lint and one MR pipeline run, so both belong in the proof.

## Dependencies

None. The protector component include and the CI configuration are on `main`, and no open work item touches this job.

## Approach

Keep the component include and inputs untouched so the component keeps owning the check script and the pinned version. Disable the included job with a local rule, and declare a second local job in the same `check` stage that pulls the stage, image, interruptible flag, coverage, variables, script and artifacts from the component job with `!reference`, carries the exit-code retry and no `when`, and copies the component's five pipeline rules. Rejected: putting `exit_codes` on the included job, because the included `when` survives the merge and drops the exit-code retry; and neutralising `when` with `null` or `[]`, which lints but relies on undocumented handling.

Extend the existing CI-config test to read and assert the two local job blocks. The merged check against the included component belongs in the proof because the unit test reads the file only.

## Acceptance criteria

- Given a protector check whose script exits with status `2` or `128`, when GitLab runs the job, then it is retried automatically, up to two times, without a person retrying it.
- Given a protector check with a policy violation that exits with status `1`, when the job runs, then it ends red on its first attempt and is not retried.
- In the merged pipeline configuration, the job that runs the check has `retry: max: 2`, `exit_codes: [2, 128]` and no `when` key, is tagged `nix`, runs in the component's `check` stage, and references the component job's script, variables and artifacts.
- In the merged configuration, `protector:check` only disables itself and runs nothing; the include with `stage: check`, `gate: ci` and `version: 540841b1` is unchanged.
- The new job runs on merge request, default branch, pipeline, trigger and api pipelines, as the component job did, and no other pipeline rule or job changes.
- The CI-config test asserts both local blocks and fails if the running job gains a `when` key, loses an exit code, or stops referencing the component job.

## Proof

- CI lint of the merged configuration from this branch, showing the joined `protector-check` job's retry mapping, references and rules, and `protector:check`'s disabling rules.
- An MR pipeline from this branch where `protector-check` runs green, plus the job list showing no `protector:check` job.
- The package test run covering the extended assertions in `src/ci/dispatch-retry-jobs.test.ts`.
- The diff of the CI configuration showing only the two local blocks changed and no other job or the include touched.

## Open decisions

None.
