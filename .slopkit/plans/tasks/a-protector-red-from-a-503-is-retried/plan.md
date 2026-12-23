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

The merge gate paid for it. `!365` stalled with an open `human::question` asking a person to retry the job. `!366` needed two retried job ids to go green. Main pipeline `21696` was green only after a job retried at 16:00. The same 503 failed deploy-pipeline jobs nine times on 12-20, and the deploy jobs retry every `script_failure` because repeating a deploy is safe. A protector finding is not: job `109425` on 12-20 failed with exit status `1` (`Check violations do not match the expected set`), so a retry that also catches exit status `1` would run a real violation three times before the gate reded.

## In scope

- The job that runs the protector check carries an exit-code retry of at most two attempts for exit statuses `2` and `128` only, and no `when` list.
- The included component's `protector:check` job is disabled so the component does not run the check a second time, while the component include and its inputs (`stage: check`, `gate: ci`, `version: 540841b1`) stay unchanged.
- The running job still takes its stage, image, interruptible flag, coverage, variables, script and artifacts from the component's job, runs under the same five pipeline rules the component job used (merge request, default branch, pipeline, trigger, api) with the `nix` tag, and appears in pipelines as `protector-check`.
- The CI configuration test covers both local blocks: the disabling rules and absence of a retry, and the running job's retry mapping, the absence of a `when` key, and its references to the component job.

## Out of scope

- Changing the `slopkit/protector/check` component, its retry or its inputs.
- Any other job that fetches from GitLab, and the default pipeline retry.
- The dropped-runner retry the component used to set on this job: GitLab accepts one retry selection, and the spec records this trade.
- The `kit-publish-dry-run` error, the `publish-chromium` 403, the open human questions and stale approvals, and Protector's own adapter cache or policy stack.
- Rewriting older plans, specs or notes that name `protector:check`; only live configuration, scripts and current documentation are in scope.

## Risks and unknowns

- **The merged configuration is the only proof that the references resolve after the override.** A local `protector:check` block already exists with `tags: [nix]`; adding a never rule there and taking the component keys by `!reference` is behaviour the file-reading test cannot see. Check: lint the merged configuration (`include_merged_yaml: true`) on the MR branch and confirm `protector-check` resolves with the component's image, script, variables and artifacts, and `protector:check` has only `rules: [{when: never}]`. Fallback: if a reference resolves empty or the override hides the component keys, stop and report the linted output instead of copying the component's script into the repository, which would drift on the next component bump.
- **The copied five pipeline rules can drift from the component.** The override replaces the rules a reference would read, so the running job copies them. Check: the linted merged configuration shows the same five `if` conditions on `protector-check` as the component template, and the job still appears on merge request and default-branch pipelines. Fallback: adjust the copied rules to match the component template.
- **The include tracks `@main` while the job keys come from the component.** A component change that renames a job key or removes one referenced here fails at lint time rather than silently. Check: the merged lint and the MR pipeline's `protector-check` job. Fallback: report the component change instead of inlining its script.
- **The job name changes.** Check: search scripts, tests and current docs for `protector:check` and confirm only the local disabling block and older records mention it. Pipeline jobs and traces carry `protector-check`.
- **The CI-config test reads the file only.** It proves the local blocks, not the include merge; the merged lint and the MR pipeline settle that, so both belong in the proof.

## Dependencies

None. The protector component include and the CI configuration are on `main`, and no open work item touches this job.

## Approach

Keep the component include and inputs untouched so the component keeps owning the check script and the pinned version. Turn the existing local `protector:check` override into the disabling block with a never rule, and declare a second local job in the same `check` stage that pulls the component job's stage, image, interruptible flag, coverage, variables, script and artifacts with `!reference`, carries the exit-code retry and no `when`, and copies the component's five pipeline rules. Rejected: putting `exit_codes` on the included job, because the included `when` survives the merge and drops the exit-code retry; and neutralising `when` with `null` or `[]`, which lints but relies on undocumented handling.

Extend the existing CI-config test to read and assert the two local job blocks. The merged check against the included component belongs in the proof because the unit test reads the file only.

## Acceptance criteria

- Given a protector check whose script exits with status `2` or `128`, when GitLab runs the job, then it is retried automatically, up to two times, without a person retrying it, and ends red if every attempt fails.
- Given a protector check with a policy violation that exits with status `1`, when the job runs, then it ends red on its first attempt and is not retried.
- In the merged pipeline configuration, the job that runs the check is named `protector-check`, has `retry: max: 2`, `exit_codes: [2, 128]` and no `when` key, is tagged `nix`, runs in the component's `check` stage, and takes the component job's image, script, variables and artifacts.
- In the merged pipeline configuration, `protector:check` runs nothing and only disables itself; the include with `stage: check`, `gate: ci` and `version: 540841b1` is unchanged.
- The check runs on merge request, default branch, pipeline, trigger and api pipelines, as the component job did, and no other job or pipeline rule changes.
- The CI-config assertions fail if the running job gains a `when` key, loses an exit code or the retry maximum, or stops referencing the component job, and if `protector:check` gains a retry or stops disabling itself.

## Proof

- CI lint of the merged configuration from this branch, showing the joined `protector-check` job's retry mapping, references and rules, and `protector:check`'s disabling rules.
- An MR pipeline from this branch where `protector-check` runs green, plus the job list showing no `protector:check` job.
- The package test run covering the extended assertions in `src/ci/dispatch-retry-jobs.test.ts`.
- The diff of the CI configuration showing only the two local blocks changed and no other job or the include touched.

## Open decisions

None.
