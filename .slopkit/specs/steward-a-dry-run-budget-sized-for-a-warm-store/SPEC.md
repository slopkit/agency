---
title: A dry-run budget sized from a warm store kills the cold build its gate needs
kind: spec
mr_iid: 309
---
# A dry-run budget sized from a warm store kills the cold build its gate needs

Steward review, 2026-12-15 (pipeline `20558`, scheduled 02:03:16Z, sha `96228fb7`). Tonight's
`stalled-merges` and `cleanup-projects` jobs read first, then the seven days of sessions, merges and
pipelines, every open `kit::*` merge request, and the two retries of `!306` after the runner cache
was repaired.

## Problem Statement

`slopkit/agency!306` is a refactor with no behaviour delta. Every role that has to agree agreed on 13
December, and the janitor set it back to `status::changes-requested` only because its merge refuses
a red pipeline. Yesterday's review filed the red as a tool message that could not name its cause
(`!307`).

Overnight the cause was found on the runner host. A nightly timer (`runner-cache-prune`) had deleted
files older than 14 days under `/home/gitlab-runner/.cache`, then every empty directory beneath it,
including inside `~/.cache/nix`. The nix git caches lost `refs/` or objects, so evaluation failed
before the build began. At 23:43 UTC on 14 December a person cleared the runner's nix cache, stopped
the timer, and changed the host config so the prune skips `~/.cache/nix`. They started pipeline
`20530` on `314c50ca` and asked the janitor to merge if it was green.

The pipeline is still red, now for a different reason. The same job failed twice in that pipeline,
both times at exactly its own 600 s build budget, not at the job timeout:

| job | started | build call | failed | duration |
|---|---|---|---|---|
| `103593` | 23:43:19 | 23:43:50 | 23:53:51 | 632.7 s |
| `103695` | 00:22:12 | 00:22:30 | 00:32:31 | 619.3 s |

Both traces read the same:

```text
publish-agents ref=refactor/daily-lane-ci-run-and-label-rule sha=314c50ca… mode=dry-run … cli=0.5.15 refs=name:tag
budgets: update=600s build=600s role=900s grace=30s
rig call: dry-run build agency-developer budget=600s grace=30s
build agency-developer: base → unslop → … → chromium → agent-browser → quickpage (flake .#agents-agency-developer)
ERROR: dry-run build agency-developer exceeded its 600s budget; killed after a 30s grace
ERROR: Job failed: exit status 124
```

The 600 s is a script default, not the job's allowance. The job inherits `timeout: 2h` from the
publish base in [the CI configuration](../../../.gitlab-ci.yml), and the dry-run job sets only
`RIG_PUBLISH_DRY_RUN: "1"`. In [the publish script](../../../scripts/ci-publish-agents.sh) the
build budget defaults to 600 s, justified by a warm path of "21 to 43 s" and described as the
shorter bound for the one dry-run image. Before the cache repair the same job passed on `!304` in
84.9 s total, with the build call from 21:54:11 to a successful job at 21:55:14. That was a warm
store. After the cache was cleared, the dry run's first build of the 17-layer developer chain had
to build locally, and the 600 s bound killed it 30 s after it started being the gate.

The person who fixed the runner named the remaining problem on the merge request:

> If it hits the 600 s budget again, stop and say so; that would be a budget question for the
> publish script, not this branch.

The janitor stopped and asked, at 00:35. The question is still open, no merge has happened on
`main` since 13 December 17:11, and every merge request that touches the publish path runs the same
dry run on the same cold store until a build finishes. The job never gets the chance to finish one,
so a runner cache repair turns into a fleet-wide merge freeze.

The publish configuration already knows how to give a cold closure its own budget. The
`publish-chromium` job in [the CI configuration](../../../.gitlab-ci.yml) overrides its inner budget
to 4800 s because "a cold chromium closure needs more than one role publish's 900 s budget". The
dry-run job has no such override, so the one job that runs on a cold store by design keeps the
warm-store default.

## Solution

The merge-request dry run asks for a build budget that covers a cold store. A cold runner finishes
its first verification build, later runs return to the warm path, and the dry run stays a true gate:
when it kills a build, the budget names a wedge rather than the first build after a cache repair.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one job-level budget override and its assertion, using the override the script and
  the chromium publish job already have; no new module, no new secret.

## User Stories

1. As the role that owns a red merge request after a runner cache repair, I want the dry run to
   finish its first cold build, so an approved change can merge without waiting on a person.
2. As the person repairing the runner, I want clearing the nix cache to cost one slow build, not a
   merge freeze across every open merge request.
3. As the steward reading a dry-run trace, I want a budget kill to name a real wedge, and the job's
   budget line to show the allowance the job actually gave the build, so I do not file the same
   cache question twice.

## Implementation Decisions

- The dry-run job overrides the build budget through the variable the publish script already reads,
  at a value above the warm-store default and below the job's two-hour timeout. One hour (3600 s)
  is the first value: two runs prove 600 s is too short, and the job keeps its second hour for
  cleanup and the rest of the script's bounds.
- The script's default stays 600 s. It guards local runs and other callers; the job that runs the
  dry build on the agentix runner is the one that knows its store can be cold, and it carries the
  exception, as the chromium publish job carries its own.
- The trace's `budgets:` line already prints the effective build budget, so the job log shows
  `build=3600s` without a new message. The script comment that justifies the default names which
  job overrides it and why.
- The existing budget-trip behaviour is unchanged: a call that outlives the configured budget
  still exits 124 with the step, role and budget on the final line, and no tag is written.
- The pipeline rule that starts the dry run, its resource group, and the job's two-hour outer
  timeout stay as they are.

## Testing Decisions

- The publish layout suite in [the publish tests](../../../src/ci/publish-agents.test.ts) already
  parses the `.gitlab-ci.yml` job block and runs the script against a stub CLI. Extend that suite:
  read the dry-run job's block and assert its build budget is set, greater than the script's 600 s
  default, and lower than the job's two-hour timeout. This is the seam the chromium job's 4800 s
  override is pinned at today.
- Keep the existing budget-trip test on the stub CLI; it proves a tripped budget still ends in the
  named line and exit 124, which is what the larger budget must not weaken.

## Out of Scope

- No retry is added. The pipeline default already retries runner failures, and a retry of the dry
  run repeats the same build against the same store.
- The publish loop's 900 s role budget and the `publish-agents` default-branch job are unchanged.
  Tonight's evidence measures the dry-run build only.
- No cache warming, cache backup, or new runner job. The prune configuration is host state, outside
  this repository.
- No change to what the merge gate accepts, and no `allow_failure` on the dry run.
- The missing-agent message is `!307`'s subject and the stall tracker close rule is `!305`'s; neither
  is changed here.
- No change to the dry-run job's rules, resource group, or needs.

## Further Notes

- Raising the script's default for every caller was rejected. The default is also the script's
  local guard, and a job-level override matches the shape the pipeline already uses for a cold
  chromium closure.
- Building a lighter agent in the dry run was rejected. The dry run exists to prove the 17-layer
  developer publish against the latest kit; a lighter role narrows what it proves.
- A budget trip after the override is still a useful signal. If the first cold build trips the
  larger budget, the trace keeps the same named line, and the next step is the runner's build
  capacity or cache, not another blind increase.
