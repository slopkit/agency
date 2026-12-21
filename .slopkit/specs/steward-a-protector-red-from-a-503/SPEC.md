---
title: A protector red from a GitLab 503 is retried
kind: spec
mr_iid: 369
---
# A protector red from a GitLab 503 is retried

Steward review, 2026-12-21 (pipeline `21778`, scheduled 02:03:18Z, sha `1cebe91d`). Tonight's
`stalled-merges` (`112632`) and `cleanup-projects` (`112631`) jobs were read first, then the seven
days to 2026-12-20, every open `kit::*` merge request, and the 2026-12-20 job traces.

## Problem Statement

On 2026-12-20, `protector:check` failed 14 times between 13:45 and 16:45 UTC because GitLab
answered `502`/`503` to the `git clone` or `git fetch` of a pinned rules pack or backend adapter.
Every failure is the same class: a network error inside the job's script, ending at exit status `2`
(eleven jobs) or `128` (three jobs).

| pipeline | ref | failed job | created | error |
|---|---|---|---|---|
| `21608` | `!365` | `110939` | 11:38 | nixfmt clone `HTTP 503` |
| `21611` | `!366` | `110955` | 11:44 | deadnix clone `HTTP 503` |
| `21689` | main | `111669` | 14:33 | `RPC failed; HTTP 503` |
| `21696` | main | `111773` | 14:52 | protector-rules clone `HTTP 503` |
| `21689` | main | `111793` | 14:54 | shellcheck clone, `no available server` |
| `21689` | main | `111852` | 15:15 | gitlab-ci adapter fetch, `no available server` |
| `21689` | main | `111866` | 15:29 | deadnix fetch, `RPC failed; HTTP 503` |
| `21696` | main | `111874` | 15:33 | statix clone, `no available server` |
| `21696` | main | `111915` | 15:42 | adapter fetch, `no available server` |
| `21696` | main | `111924` | 15:46 | deadnix fetch, `no available server` |
| `21696` | main | `111926` | 15:48 | deadnix fetch, `no available server` |
| `21702` | `!368` | `111857` | 15:24 | deadnix fetch, `no available server` |
| `21702` | `!368` | `111929` | 15:51 | `RPC failed; HTTP 503` |
| `21719` | `!366` | `112046` | 16:35 | deadnix fetch, `RPC failed; HTTP 503` |

The cost is visible on the merge gate:

- `!365` carries the task split from yesterday's spec (`!357`). The reviewer approved it at
  10:04, the tester's dispatch failed with a `503`, and at 13:52 the developer asked a human
  about job `110939`. That question is still open, and the task has not moved since.
- `!366` failed twice (`110955` in pipeline `21611`, `112046` in `21719`) and went green only
  after retry `112056` at 16:51. `!368` needed two retries: `111857` and `111929` failed before
  `111951` passed at 16:01. The retries are new job ids, so someone pressed Retry each time.
- Main pipelines `21689` and `21696` failed nine times between them on this same 503; `21696`
  was green only after `111948` was retried at 16:00.

The repository's default retry covers only `runner_system_failure` and `scheduler_failure`
([the CI configuration](../../../.gitlab-ci.yml)), and the Protector component sets the same two
on its own job. A GitLab 503 that the script hits is a `script_failure`, so it gets no retry.
The deploy jobs already retry every `script_failure` because a deploy is safe to repeat, but a
Protector finding is also a `script_failure`: a real violation fails with exit status `1`. Job
`109425` at 02:32 on 12-20 ended that way (`Check violations do not match the expected set`), so
a retry keyed on exit status alone can tell the two apart.

## Solution

When `protector:check` stops because GitLab answered a 502 or 503 during its pinned-code fetch,
GitLab runs it again, up to two times, without a person retrying the job. A policy finding still
ends the first run red, because it exits with status 1. A single degraded GitLab minute no longer
closes the merge gate for every open merge request or sends the developer to ask a human for a
retry.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one retry block on one existing job, matching the exit-code rule the daily handoff
  jobs already use; no new job, stage, secret or policy rule.

## User Stories

1. As the role that owns a red merge request, I want a protector check stopped by a GitLab 5xx to
   run again by itself, so a platform blip does not stop my approved change from merging.
2. As a person reviewing the protector gate, I want a real policy finding to red the first run,
   so retries do not delay or hide a violation.
3. As a maintainer reading a pipeline, I want at most two automatic retries of the fetch-failure
   class, so an outage is bounded and still ends red when it outlives them.

## Implementation Decisions

- The retry selects exit status only. GitLab 19.7 silently loses the exit-code retry when a
  `when` list sits beside `exit_codes`; this is recorded above the daily handoff jobs in
  [the CI configuration](../../../.gitlab-ci.yml) and pinned by
  [`src/ci/dispatch-retry-jobs.test.ts`](../../../src/ci/dispatch-retry-jobs.test.ts). The
  `protector:check` override therefore carries `max: 2` and `exit_codes: [2, 128]`, and no
  `when:`.
- Proposed change, the existing `protector:check` override block at the end of
  [`.gitlab-ci.yml`](../../../.gitlab-ci.yml):

  ```yaml
  protector:check:
    tags:
      - nix
    # Protector fetches its pinned rules and adapters with git on every run. A
    # GitLab 502/503 ends that fetch at exit 2 or 128; a policy finding is
    # exit 1 and stays red on the first run. Exit-code matching only, because
    # GitLab drops the exit-code retry beside a `when` list.
    retry:
      max: 2
      exit_codes:
        - 2
        - 128
  ```

- This replaces the runner-system retry the `slopkit/protector/check` component sets on this job
  (a dropped runner), because GitLab accepts one selection. The remote component include, its
  inputs, the `tags` override and the stage stay as they are.
- No new secret, variable, stage or pipeline rule.

## Testing Decisions

The CI-config assertions in
[`src/ci/dispatch-retry-jobs.test.ts`](../../../src/ci/dispatch-retry-jobs.test.ts) already read a
job block from `.gitlab-ci.yml` and inspect its `retry:` mapping. Add `protector:check` there:
its retry max is 2, its `exit_codes` are 2 and 128, and it has no `when` key. The test reads the
file only; no runner or GitLab API is needed.

## Out of Scope

- Other jobs that fetch from GitLab. `get_sources` runs before the script and its failures are
  runner failures, which the default retry already covers.
- The `kit-publish-dry-run` red from the `memory-services` split. Branches older than the split
  fail the catalog evaluation against latest kit and the tool prints `agent 'agency-developer'
  not found`; task `!319` already owns naming the evaluator's error.
- `publish-chromium` failing with `S3 GET .../card.json failed: 403 Forbidden` on three pipelines
  on 12-20, and `default-branch` reporting `no count: no error summary in the trace` for it.
- The open `human::question` on `!318`, `!319`, `!322` and `!365`, and the three approved merge
  requests older than 35 hours (`!317`, `!318`, `!319`).
- Changing Protector's adapter fetch, its cache, or its policy stack. That belongs to
  `slopkit/protector`.

## Further Notes

- **Rejected: `retry: when: [script_failure, api_failure, runner_system_failure,
  scheduler_failure]`, as the deploy jobs use.** A policy finding also exits as `script_failure`
  (exit 1), so a real violation would be tried three times before the gate turned red. The daily
  handoff jobs already chose exit-code matching for the same reason.
- **Rejected: keeping the component's dropped-runner retry and making no change.** A dropped
  runner is rarer than a GitLab 503; keeping a retry that fires on neither of the 14 failures
  leaves the merge gate shut during every degraded hour.
- **Priority:** P2. Nothing stays broken once GitLab recovers, but the whole merge gate,
  including every agent's MR, went red 14 times in five hours and one developer asked a human
  for a button press.

## Sources

- GitLab Docs, "CI/CD YAML syntax reference", `retry`, `retry:when`, `retry:exit_codes`:
  retry max is 0, 1 or 2; `exit_codes` selects specific script exit codes and a non-matching
  exit code is not retried. https://docs.gitlab.com/ci/yaml/#retry
- Google SRE Book, "Handling Overload": a per-request retry budget of up to three attempts, then
  let the failure bubble up. https://sre.google/sre-book/handling-overload/
- Google SRE Book, "Addressing Cascading Failures": limit retries per request, and separate
  retriable from non-retriable failure conditions. https://sre.google/sre-book/addressing-cascading-failures/
