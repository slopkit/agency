---
title: The dry-run build budget covers a cold store
status: "status::draft"
kind: task
spec: steward-a-dry-run-budget-sized-for-a-warm-store
mr_iid: 309
---
# The dry-run build budget covers a cold store

**Outcome:** the merge-request publish dry run gives its build call one hour (3600 s), through the
same per-job override the cold chromium publish already uses, so the first 17-layer developer build
after a runner cache repair finishes instead of being killed at the warm-store 600 s default; the
script's own default and the merge gate are unchanged.

**Spec:** `.slopkit/specs/steward-a-dry-run-budget-sized-for-a-warm-store/SPEC.md`, user stories 1
to 3.

## Problem and evidence

`kit-publish-dry-run` inherits `timeout: 2h` from `.publish_agents` but only sets
`RIG_PUBLISH_DRY_RUN: "1"`. Its build call is bounded by the publish script's `BUILD_BUDGET` default
of 600 s, sized from the warm path of "21 to 43 s". On `!306`'s pipeline `20530`, jobs `103593` and
`103695` both printed the 17-layer `agency-developer` chain and were killed by that bound
(`ERROR: dry-run build agency-developer exceeded its 600s budget`, exit 124) at ~630 s. The same
job passed on `!304` in 84.9 s on a warm store.

The runner cache was cleared on 14 December after a prune timer emptied the nix git caches. Until a
build completes, every merge request touching the publish path runs the same dry run against the
same cold store and dies at 600 s, so a runner repair freezes every merge on the publish lane.
`publish-chromium` already carries a job-level `KIT_PUBLISH_ROLE_BUDGET: "4800"` for exactly this
cold-closure case; the dry-run job carries no equivalent for its build.

## In scope

- The merge-request dry-run job sets the build budget through `KIT_PUBLISH_BUILD_BUDGET` to 3600 s
  in its job-level variables, beside the dry-run flag, under the existing 2 h job timeout.
- The script's `BUILD_BUDGET` default stays 600 s; the comment that justifies the default names the
  dry-run job as the caller that overrides it for a cold store, as the chromium publish job does.
- The effective budget is visible in the trace's existing `budgets:` line as `build=3600s`; no new
  trace message.
- A budget trip keeps its current behaviour: named step, role and budget on the final line, exit
  124, no tag written.
- The publish layout suite pins the dry-run job's budget the way it pins the chromium override:
  present, above the script's 600 s default, below the job's two-hour timeout.

## Out of scope

- No change to the script's 600 s default, the 900 s role budget, the 600 s update budget, or the
  `publish-agents` default-branch job.
- No retry, no cache warming, no new runner job, no change to the job's rules, needs, resource
  group, outer timeout, or to what the merge gate accepts.
- No change to the missing-agent message (`!307`) or the stall tracker (`!305`).

## Risks and unknowns

- **A group or project variable of the same name outranks the job's YAML variable.** That is the
  recorded trap that made a job's `variables:` lose to a group value. The check is the MR's own
  `kit-publish-dry-run` trace printing `build=3600s` in its `budgets:` line; if it prints 600 s, the
  override did not win and is not proven.
- **The layout suite pins the job's variable block shape.** It matches `variables:` directly
  followed by `RIG_PUBLISH_DRY_RUN: "1"`; adding the budget above that line breaks the check, and a
  second `variables:` block later in the job would not work. The check is the suite staying green
  with both variables in one block.
- **The script-default ordering check assumes build is below role.** It reads the script's defaults
  (`600 < 900`). A change that raised the script default instead of adding a job override would
  trip it, and the spec rejects that anyway; the check is that the default stays 600 while the job
  override is asserted separately.
- **3600 s may still be short of the true cold build.** One hour is the value the spec settles on:
  the job keeps its second hour for the rest of the script's bounds. If a cold build trips 3600 s,
  the trace's named line still points at the wedge and the next step is runner capacity or cache,
  not a blind increase. This MR's own dry-run job is the first proof; a run that completes under
  the new bound settles the sizing for the observed 17-layer chain.
- **The test could pin a literal and miss the relationship.** A test that only asserts `"3600"`
  would not catch a budget above the job timeout or below the default. The check is asserting the
  ordering against the parsed script default and the inherited job timeout, as chromium's is.

## Dependencies

None. No other plan or MR touches this job's budget, and the layout suite it extends already parses
the CI job block and runs the script against a stub CLI.

## Approach

Use the per-job override the script already reads and `publish-chromium` already uses, for the same
reason: the job that runs on the agentix runner owns the exception for a cold store, and the script
default stays the local and other-caller guard. Put the value beside the dry-run flag so the job
block states its whole budget contract, and update the default's justifying comment to name the
override. Pin the relationship in the existing publish layout suite rather than a literal value.

Rejected: raising the script default for every caller (loses the local guard and breaks the
script-default ordering the suite asserts); building a lighter agent in the dry run (narrows what
the gate proves); a retry (repeats the same build against the same cold store).

## Acceptance criteria

- The merge-request dry-run job runs its developer build with a 3600 s budget and its trace's
  `budgets:` line reads `build=3600s`, above the script's 600 s default and below the job's two-hour
  timeout.
- A cold runner finishes the first `agency-developer` build inside that budget, so a merge request
  on the publish path gets a verdict from the dry run instead of a budget kill.
- The script's default build budget is still 600 s for a local or other caller that sets no
  override, and the budget-trip path still names the step, role and budget and exits 124.
- The dry-run job's rules, needs, resource group, outer timeout and merge-gate meaning are
  unchanged, and `publish-chromium`'s 4800 s override and the role publisher are unchanged.

## Proof

- Publish layout suite: the dry-run job block sets the build-budget variable, and its value is
  greater than the parsed script default and less than the inherited 2 h job timeout; the existing
  chromium override assertion and the budget-ordering / budget-trip cases still pass. Run
  `npm run check:types`, `npm run lint`, `npm test`.
- The MR's own pipeline runs `kit-publish-dry-run`: its job log shows `budgets: … build=3600s …`
  and the dry-run build of `agency-developer` either completes or ends in the named budget line at
  3600 s.
- The stub-CLI budget-trip case still ends in `exceeded its 1s budget; killed after a 2s grace` and
  exit 124, proving the larger job budget did not weaken the named-trip behaviour.

## Open decisions

None. The 3600 s value, keeping the 600 s script default, and the overlap with the cold-store
sizing are settled in the spec.
