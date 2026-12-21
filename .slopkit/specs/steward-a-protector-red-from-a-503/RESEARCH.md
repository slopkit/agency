# Research: retrying a protector check that hit a GitLab 503

Fetched 2026-12-21 for `SPEC.md` in this directory. Claims below are quoted from the page that
owns them; search discovery came from Brave (`web_search`), and the primary pages were read with
`curl`. Local evidence is from this checkout, the 2026-12-20 job traces and pipeline `21778`.

## GitLab Docs, CI/CD YAML syntax reference: `retry`

<https://docs.gitlab.com/ci/yaml/#retry>

> Use `retry` to configure how many times a job is retried if it fails. If not defined, defaults
> to 0 and jobs do not retry. When a job fails, the job is processed up to two more times, until
> it succeeds or reaches the maximum number of retries. By default, all failure types cause the
> job to be retried. Use `retry:when` or `retry:exit_codes` to select which failures to retry on.

> `retry:exit_codes`: Use `retry:exit_codes` with `retry:max` to retry jobs for only specific
> failure cases. `retry:max` is the maximum number of retries, like `retry`, and can be `0`, `1`,
> or `2`. ... Supported values: a single exit code, an array of exit codes.

The docs' example: a job that exits `1` with `retry: max: 2, exit_codes: 137` is not retried; a
job that exits `137` is retried up to two times. Generally available in GitLab 17.5; the server
answers `version: 19.7.0` (`GET /version`, 2026-12-21).

Read against this project: `protector:check` currently has no retry that matches a script exit
code. The 14 failures on 2026-12-20 all ended at exit status `2` (11 jobs) or `128` (3 jobs),
from `git clone`/`git fetch` answering HTTP 503 to GitLab. A policy
finding ends at exit status `1` (`109425`: `Check violations do not match the expected set`).
GitLab retries only the two exit codes, so the finding still fails on its first attempt.

## This repository's own rule for `when` beside `exit_codes`

`.gitlab-ci.yml`, above the daily handoff jobs:

> 75 is the handoff's own "the runtime was not there": the command could not reach it, so the
> work is undone and a retry can do it. A refusal exits 1 and a missing token exits 1, and
> neither is retried. GitLab refuses `retry: when` beside `exit_codes`, so there is no `when`
> list here.

`src/ci/dispatch-retry-jobs.test.ts` pins the same rule:

> GitLab takes one or the other, and a job holding both silently loses the exit-code retry.

Read against this project: the retried Protector job uses `max: 2` and `exit_codes: [2, 128]`
with no `when:`. That drops the component's runner-system retry on that job; the spec records
the trade.

## GitLab include merge on the same job name

`slopkit/protector` `templates/check.yml` on `main` (fetched 2026-12-21) defines the included
job with a retry:

> protector:check:
>   ...
>   retry:
>     max: 2
>     when: [runner_system_failure, scheduler_failure]

GitLab merges hashes from an included job into a local job of the same name. Checked through
`POST /projects/slopkit%2Fagency/ci/lint` with `include_merged_yaml: true` on 2026-12-21: a
local `protector:check` carrying `retry: max: 2, exit_codes: [2, 128]` produced this merged job:

> retry:
>   max: 2
>   when:
>   - runner_system_failure
>   - scheduler_failure
>   exit_codes:
>   - 2
>   - 128

So overriding `retry` on the included job leaves both keys in place, which is the pair
`src/ci/dispatch-retry-jobs.test.ts` says silently loses the exit-code retry.

The fix shape, also linted through the same endpoint against this repository's
`.gitlab-ci.yml`: override `protector:check` with `rules: [{when: never}]`, and declare a local
`protector-check` job with `stage`, `image`, `interruptible`, `coverage`, `variables`, `script`
and `artifacts` pulled with `!reference [protector:check, ...]`, the component's five `rules`
copied (the override replaced the ones a reference would read), `tags: [nix]`, and
`retry: max: 2, exit_codes: [2, 128]`. The merged configuration was valid, `protector:check`
had `rules: - when: never`, and `protector-check` resolved with `retry: max: 2, exit_codes: [2,
128]` and no `when`.

## Google SRE Book, "Handling Overload"

<https://sre.google/sre-book/handling-overload/>

> First, we implement a per-request retry budget of up to three attempts. If a request has
> already failed three times, we let the failure bubble up to the caller. The rationale is that
> if a request has already landed on overloaded tasks three times, it's relatively unlikely that
> attempting it again will help because the whole datacenter is likely overloaded.

Read against this project: `max: 2` is three attempts total, the same bound; a GitLab outage
longer than the retries still ends red, which is the intended backstop.

## Google SRE Book, "Addressing Cascading Failures"

<https://sre.google/sre-book/addressing-cascading-failures/>

> Limit retries per request. Don't retry a given request indefinitely. ... Use clear response
> codes and consider how different failure modes should be handled. For example, separate
> retriable and nonretriable error conditions. Don't retry permanent errors or malformed
> requests in a client, because neither will be fixed by retrying.

Read against this project: the exit codes separate the two conditions already: `2` and `128`
are the GitLab fetch failures, `1` is the policy finding. Retrying `1` would be the mistake
this passage names.

## Local evidence

- Pipeline `21778` (`schedule`, sha `1cebe91d`, 02:03:18Z): `stalled-merges` `112632` read
  `read=5 approved=5 pages=2 merged-since=11 closed-since=0 lanes=4 lane-findings=1
  lane-unjudged=0`, named `!317`, `!318`, `!319` approved with no merge step, and redrove
  `!317` and `!362`. `cleanup-projects` `112631` archived and deleted one test project
  (`archived=1 failed=0`, `deleted=1 failed=0`). `default-branch` `112633` reported
  `sha=1cebe91d head=21739 success | last-red=21714 publish-chromium (no count: no error
  summary in the trace) 9h11m ago`. `webhook-deliveries` `112634` reported `refused=2 in 1
  project(s) since=2026-12-20T02:03:30Z unread=0` (`slopkit/hunt`, two internal errors).
- Failed job API for `slopkit/agency`, 2026-12-20: 14 `protector:check` failures with
  `failure_reason=script_failure` between 11:38 and 16:45 (jobs `110939`, `110955`, `111669`,
  `111773`, `111793`, `111852`, `111866`, `111874`, `111915`, `111924`, `111926`, `111857`,
  `111929`, `112046`). Trace tails end `ERROR: Job failed: exit status 2` or `128`; each names
  `git clone failed` or `git fetch --tags --force origin failed` against
  `gitlab.techtailors.net` with `HTTP 503` or `no available server`.
- `!365` notes: reviewer approved 10:04, tester dispatch failed 10:05 `status=503`; developer
  asked a human at 13:52 about pipeline `21608` and job `110939`. The label history has
  `human::question` since 13:52 and no later note.
- `!366` pipeline `21611` job `110955` failed 13:45, pipeline `21719` job `112046` failed
  16:45, job `112056` passed 17:00. `!368` pipeline `21702` jobs `111857` and `111929` failed,
  `111951` passed 16:01.
- `.gitlab-ci.yml` `default.retry` (lines 38-42) is `max: 2` with `when: [runner_system_failure,
  scheduler_failure]`. The `slopkit/protector/check@main` component's own job block sets the
  same two. The `protector:check` override in `.gitlab-ci.yml` sets only `tags: [nix]`.
- `src/ci/dispatch-retry-jobs.test.ts` parses a top-level job block and its `retry:` mapping
  for `.gitlab-ci.yml` and `templates/gitlab-ci/agentic.yml`; that is the existing seam for a
  CI-config assertion.
