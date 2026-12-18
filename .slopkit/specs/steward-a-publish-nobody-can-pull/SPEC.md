---
title: A fleet nobody checks, and a red nobody can name
kind: spec
mr_iid: 282
---
# A fleet nobody checks, and a red nobody can name

Steward review, 2026-12-06 (pipeline `19645`, sha `5d4eb1b9`), re-read by the scaffolder on
2026-12-12 after main fixed the card address. Every number, command and trace line quoted here is in
[RESEARCH.md](RESEARCH.md).

## Problem Statement

The record `rig` pulls can answer with an older state than the last green publish, and no job watches
it. On 11 December job `101484` read every role's `latest` at 08:40 to 08:56 and ended `22/22 tag(s)
satisfied`, `freshness=ok`. At 02:12 on 12 December the same eleven routes answered the state of 5
December: five 404 and six at the timestamps of the 5 December writes.

```text
developer 404
documenter 200 2026-12-05 08:50:27
steward   200 2026-12-05 09:08:18
```

The five roles with no `latest` were developer, janitor, operator, planner and reviewer, the five whose
`:latest` publish call failed on 5 December. A session for
one of them has no image to pull, and nothing in the pipeline said so. The 04:59 publish on 12 December
rewrote all eleven by 05:27.

The reds this spec started from came from the check reading the wrong card. Main fixed that on 6 and 9
December (`514a07d`, `a417e1e`): every tag card lives at `<kind>/<name>/tags/<tag>`, the route `rig`
pulls, and the old `name@tag` cards are 0.4.x leftovers frozen at 29 November. That fix is not in
question here.

Three gaps survive it.

- A publish reads only the targets it wrote. A chromium run reads its layer. Between a rollback and the
  next role publish, no job looks at the fleet, and the path gates can keep that publish days away.
- A missing `latest` is named when a role run reads it, never repaired, so the artifact returns only
  when the next publish rewrites every tag.
- The red line still cannot count its error. `default-branch` job `98904` printed
  `last-red=19611 publish-chromium (no count: no error summary in the trace)` over a trace holding
  `ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag`. The reader's pattern matches
  `error TS…` and `…Error:`, not a bare `ERROR:` line, and main still carries that pattern. A failed
  publish prints `ERROR: publish failed for <ref>`, so every publish failure reads the same way.

## Solution

A publish ends by proving the fleet's inventory: every role's `latest` is read at the route `rig` pulls,
a missing one is republished once and re-read, and the job reds only if it is still missing. The nightly
default-branch line states the same inventory, so a rollback between publishes is visible the next
morning. A red default branch counts and quotes the error its trace carries.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one inventory read with two callers and one reader rule, each added where the pipeline
  already looks. No new job, secret, or schema.

## User Stories

1. As an operator, I want every publish to read all eleven `latest` tags and repair a missing one, so a
   fleet that lost an artifact gets it back at the job that can see the gap.
2. As the steward reading the nightly line, I want the fleet's inventory on it, so a rollback between
   publishes is visible the next morning instead of at the next push.
3. As an agent woken on a red default branch, I want the line to quote the error its trace carries, so I
   know what to fix without opening the job.

## Implementation Decisions

**Presence, not freshness.** The inventory asks whether a role's `latest` resolves, never whether it
moved. Freshness stays the read-back's job, with its existing `--skew-s`.

**One inventory read, two callers.** One module reads `<host>/agents/agency-<role>/tags/latest` for the
eleven roles from the workspace and returns which are missing. It takes the registry read as an injected
function, so it needs no registry in a test. The publish script calls it after its loop; the nightly
report calls it and appends `fleet=11/11` or `fleet=MISSING:developer,janitor` to its one line. The read
needs no credential, and the address comes from the builder the read-back already uses.

**One repair, at publish time.** A missing tag for a role gets one bounded publish of that role's
`latest` and one re-read. Still missing is a red job naming the role. A role run repairs the roles it
publishes; a chromium run repairs a missing role tag too, because it is the only writer that will see
the fleet that day, and it publishes `latest` only. The repair is the bounded publish call the loop
already makes, so a wedge names the role and the budget.

**The nightly only reports.** The report's contract is one line and no writes. A missing fleet tag
appears in the line and does not change the job's exit status; the publish is what reds.

**The job's exit status means the fleet is provable.** A tag still missing after one repair ends the
publish red.

**The reader counts a bare `ERROR:` line.** The pattern also matches `ERROR: …`, with the runner's
closing `ERROR: Job failed` still excluded. The trace excerpt in [RESEARCH.md](RESEARCH.md) is the
fixture shape.

## Testing Decisions

- Inventory: one test over a fake registry read and a fake publish call. Ten of eleven present must
  print the one `MISSING` line, make exactly one publish call, and re-read; still missing must be the
  red; all eleven present must print `fleet 11/11` and call no publish.
- Nightly: the report's existing fetch seam plus a fake registry read; the rendered line carries the
  inventory, and a missing role leaves the exit status at zero.
- Reader: one test over a captured trace whose only failure is `ERROR: ABSENT …`, following the existing
  trace fixtures, plus the existing epilogue case to prove `ERROR: Job failed` is still excluded.
- The address is already pinned by the read-back's own test (`<kind>/<name>/tags/<tag>`); the inventory
  reuses that builder, so it needs no second address test.

## Out of Scope

- Why the route can answer an older state than the last green publish. Whether a publish rewrites the
  catalog from a stale view, a read is served an older copy, or a writer is replayed: this spec watches
  and repairs the state, and the write path belongs to `slopkit/rig`.
- The card address and the legacy `@` alias. Main fixed the address on 6 and 9 December; the alias and
  the UI that still prints it belong to the registry.
- rig's archive errors (`layer 'base' source directory is missing`, `osmani-security … source is
  missing`), which failed sixteen calls on 5 December. Their result is what the repair covers.
- Who is woken for a red default branch. That is `agency!236`, still open.
- The image tag scheme and Rig's pull policy; any merge or pipeline gate.

## Further Notes

Rejected: a settle window. The 5 December read that looked like a two-second lag was the wrong address,
and the 12 December rollback lasted at least eleven hours, so a 300s window would print the same
verdict and cost the job minutes.

Rejected: letting the nightly job red on a missing tag. The report's value is that it is green whatever
it says; a red nightly is a report nobody reads. The publish is the gate.

The reason this is a spec and not a one-line patch: the inventory is a new read in the publish loop with
a nightly caller, and the reader is a separate surface with its own fixture. A plan has to place both and
prove each one.
