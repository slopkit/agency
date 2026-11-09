---
title: Guards that name what they could not read and the grant each sweep needs
status: "status::draft"
kind: task
spec: guardian-missing-from-unreadable
source_mr_iid: 156
split_from_mr_iid: 156
mr_iid: 157
---
# A guard says which thing it could not read, and a sweep says which grant it is missing

**Outcome:** the steward-page guard stops retrying an answer that cannot change,
and never reports a page it never read as missing. Both cleanup sweeps take the
minimum access level for their action from one table, so a dry run that is short
of the grant fails instead of printing a green probe, and a `403` hint names the
role the failed call actually needed.

**Spec:** `.slopkit/specs/guardian-missing-from-unreadable/SPEC.md`, items 1 and
2. Delivery shape: single task, no epic, no milestone.

## Problem and evidence

`scripts/assert-steward-page.ts` treats every answer that is not `2xx` as "not
yet" and sleeps the whole budget. Job `80847` (2026-11-08, pipeline `16778`)
spent 120 attempts and 1854s to report:

```text
ERROR: MISSING roles/steward/daily/2026-11-08.md (slopkit/kit-memory answered 404) after 120 attempt(s) (1854s)
```

For a `404` that sentence is honest, because the steward session may still be
writing. For a `401`, a `403`, a `5xx`, or a reset connection it is false, and
the `401` case is the one a human most needs named: the guard exists to make
"the session ran and left no page" a red pipeline with a name, and it currently
also makes "the pipeline could not read the file" into that same name, after
half an hour of asking a question whose answer cannot change.

The sweeps print the token's `access_level` in their `--dry-run` probe and never
compare it with the level the action needs. Job `80892` (pipeline `16803`) shows
the gap: the same token archived five projects (`201`) and deleted none (235 x
`403`), because archiving needs Maintainer and deleting needs Owner. A dry run
of that delete sweep would have printed a passing probe and a clean summary.

The `403` hint is wrong from the other side: both scripts print `token lacks
Owner`, so the archive sweep tells a human to grant Owner when Maintainer is
what is missing. That sentence is not merely untested. `cleanup-projects.test.ts`
pins it (`hint: token lacks Owner` on an archive `403`), which is why it has
survived.

There is a third, quieter read: both probes look only at
`permissions.project_access`. On a project reached through group membership that
field is null while `group_access` carries the level, so the number printed can
be no number at all for the very token that does the nightly work. A verdict
built on `project_access` alone would report `unread` for an Owner and the guard
would be vacuous exactly where it is needed.

## In scope

**Steward-page guard**

- Every answer gets one of four classes, and the class decides both the retry
  and the closing sentence. There is no status left to reach "retry" by falling
  through a default.
  - Present: `2xx`, as today.
  - Not yet: `404`. Retry inside the budget.
  - Cannot read: `401`, `403`, and the other `4xx` whose answer a retry cannot
    change. The first such answer ends the run; no sleep, one attempt.
  - Could not read now: `5xx`, `429`, and a thrown fetch error (timeout, reset).
    Retried to the budget.
- Exit codes stay `0` present, `1` missing or unreadable, `2` misconfigured.
- The cannot-read line for `401`/`403` names the status, the token variables,
  and `slopkit/kit-memory` as the thing to check. It also says that the
  `steward-page` job supplies `GITLAB_TOKEN` from `GITLAB_GROUP_ACCESS_TOKEN`,
  because a reader told to check a variable the job never sets learns nothing.
  The other permanent `4xx` keeps the same class and names its status, without
  blaming the token.
- The exhausted transient line reads
  `COULD NOT READ <path> (<status or error>) after N attempt(s) (Ns)`.
- The exhausted `404` keeps today's exact
  `ERROR: MISSING <path> (slopkit/kit-memory answered 404) after N attempt(s) (Ns)`.
- One log line per attempt, unchanged in shape, printed before the class decides
  anything.

**Both cleanup sweeps**

- One shared table: action to minimum access level to the sentence a human
  reads. Archive is Maintainer (`40`), delete is Owner (`50`). Both sentences
  name the group and keep the "grants are a human action" clause.
- The level is the highest numeric of `project_access` and `group_access`.
  When neither is a number the probe prints `unread`.
- The existing `probe: token can read <path> (access_level=…)` line keeps its
  shape and stays the only line with that prefix. A level below the minimum adds
  one further line naming the level, the minimum, the action, and the group, and
  counts as a failed probe.
- Following from that, the run's existing summary line and exit code carry the
  verdict. No new exit path, no new counter.
- A level that cannot be read fails nothing.
- Each sweep's first `403` hint uses that sweep's own row of the table.

## Out of scope

- Granting the delete sweep Owner on `slopkit/dev-agency`. That is a human act.
- Silencing `cleanup-projects`, skipping the delete sweep, or adding
  `allow_failure`. The job stays red until it can delete.
- `.gitlab-ci.yml`: the two jobs, their tokens, and their rules.
- Selection, ordering, per-project counting, and the exit codes of real runs.
- The `403` body sentence in !131 and the integration-suite turn probe and
  merge-time split check in !155.

## Risks and unknowns

- **Which scope carries the level is an unverified assumption.** The plan reads
  both, so a wrong guess degrades to `unread` (which fails nothing) instead of
  to a false green. Check: one real dry run against a group-owned test project
  prints a number, not `unread`. If it prints `unread`, the probe is honest but
  toothless for that token and the MR must say so rather than pretend.
- **Three existing assertions change on purpose, and only those three.** The
  steward guard's network-error case now ends with `COULD NOT READ`; the archive
  hint in `cleanup-projects.test.ts` becomes Maintainer; the sweep probes gain
  the shortfall case. A reviewer should be able to match each changed expectation
  to a sentence in this plan. Anything else that moves in the diff is a defect.
- **The hint must stay credential-free.** An existing test asserts the hint does
  not contain the token value. The new sentence is composed from the group name
  and a fixed role word, so the property holds if composition stays fixed
  strings.
- **A timeout is transient, not permanent.** `AbortSignal.timeout(30_000)`
  surfaces as a thrown error, and the class must put it with `5xx`. Classifying
  it as permanent would fail the guard early on a slow GitLab, which is the
  inverse of the bug being fixed.
- **A shortfall must not skip the per-target listing.** In a dry run the probe
  runs before the target loop; a verdict that returns early would hide the list
  of projects a human is about to affect. The verdict changes the count, not the
  control flow.
- **The shared table module is imported by scripts that run as bare
  `node --experimental-strip-types`.** Relative specifiers need their `.ts`
  extension, the module must not use syntax the strip-only loader rejects
  (no constructor parameter properties), and it must be free of I/O so both
  test files keep their injected `fetchImpl`.

## Dependencies

None. !131 and !155 own neighbouring work and touch neither these three scripts
nor their tests.

## Approach

**The guard.** One small classifier beside the loop maps a status or a thrown
error to one of the four classes, and the loop asks the class two questions:
retry or stop, and which sentence closes the run. Rejected: a chain of `if`s
added to the existing loop, which is how the current fold happened, and which
would leave every future status to the same default.

**The sweeps.** The table lives in one module both scripts import, because the
two hints drifted while they were copies. Each script keeps its own listing
loop and its own probe request: the filters differ, and the test stubs route on
method, so a shared "probe and print" helper would have to be told what it is
probing anyway. Rejected: a helper that performs the probe, because it would own
the one request each test already routes.

## Acceptance criteria

**Steward-page guard**, against the injected `fetchImpl`:

- A `401` produces one attempt, no sleep, exit 1, and a line naming the token
  variables and `slopkit/kit-memory`.
- A `403` behaves the same way.
- A `400` also stops on the first attempt and exits 1, and its line names the
  status rather than the token.
- A `500`, and a thrown `ECONNRESET`, retry until the budget is spent and end
  with `COULD NOT READ <path> (<status or error>) after N attempt(s) (Ns)`.
- A `404` for the whole budget still ends with today's `ERROR: MISSING …` line,
  character for character.
- A first-attempt `200` and a page that appears mid-budget exit 0 with unchanged
  output, and the per-attempt lines are unchanged in both.

**Both sweeps**, against their existing stub seams:

- The delete sweep's dry run at `access_level: 40` prints the Owner line, exits
  1, and issues no `DELETE`.
- The delete sweep's dry run at `access_level: 50` prints today's line only and
  exits 0.
- The archive sweep's dry run at `access_level: 40` prints today's line only and
  exits 0.
- A probe body with no numeric level in either scope prints `unread` and exits
  0.
- A probe body whose level lives only in `group_access` reads that level.
- An archive `403` in a real run hints Maintainer; a delete `403` hints Owner.
  Neither hint contains the token.
- The existing `access_level=50` assertions and the probe-is-one-GET assertions
  pass unchanged.

**Whole repo:**

- `npm test`, `npm run lint`, and `npm run check:types` pass.

## Proof

- The three test files, run with `npm test`, showing the new cases and every
  changed expectation accounted for.
- One real dry-run invocation per sweep against `slopkit/dev-agency`, pasted,
  showing the probe line, whether it read a level or `unread`, and the exit code.
  The existing token holds Owner, so the shortfall cannot be reproduced live
  with it; the shortfall case is proven by the stubbed test output, and the MR
  says so rather than implying a live run showed it.
- `npm run lint` and `npm run check:types` output.
- Post-merge, the next maintenance pipeline: `cleanup-projects` still exits red
  until the grant lands, and its lines name the role per action. A real run does
  not probe, so the corrected hint is the visible change there.

## Open decisions

None. The spec fixes the exit codes, the exact `MISSING` sentence, and the probe
line; reading both permission scopes and classifying every status are the two
plan-level calls, and both fall back to a no-claim answer rather than a green.
