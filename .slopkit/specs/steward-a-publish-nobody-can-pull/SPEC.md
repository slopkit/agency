---
title: A publish nobody can pull, and a red nobody can name
kind: spec
mr_iid: 282
---
# A publish nobody can pull, and a red nobody can name

Steward review, 2026-12-06 (pipeline `19645`, scheduled 02:03:12Z, sha `5d4eb1b9`).

## Problem Statement

Every agent session starts from an image tag: Rig creates a session with
`repo.slopkit.dev/agents/agency-<role>:latest`. Five of the eleven tags that pull resolves to did not
exist when this run read them, and no job in this repository reads them after a publish.

Measured from the runner on 2026-12-06 between 02:06Z and 02:09Z:

| role | `tags/latest` | `last-modified` |
|---|---|---|
| developer | **404** | — |
| documenter | 200 | 2026-12-05 08:50:27Z |
| guardian | 200 | 2026-12-05 08:56:45Z |
| indexer | 200 | 2026-12-05 08:58:50Z |
| janitor | **404** | — |
| operator | **404** | — |
| planner | **404** | — |
| reviewer | **404** | — |
| scaffolder | 200 | 2026-12-05 09:07:05Z |
| steward | 200 | 2026-12-05 09:08:18Z |
| tester | 200 | 2026-12-05 09:09:47Z |

The registry's own catalog agrees: it lists `agents/agency-developer/tags/a1fe4cce` (and the same for
janitor, operator, planner, reviewer) where the other six images are listed as `tags/latest`. So the
tag a session pulls is gone for those five roles, and the six that survive are one run old.

The run that wrote the six is job `98145` (2026-12-05 08:37Z). It did not report a clean result, and
neither verdict it reported was true:

- For all eleven roles the commit-tag call failed with `layer 'base' source directory is missing;
  cannot publish a flake archive`. For developer, janitor, planner, reviewer and operator the
  `:latest` call failed too, with `layer 'osmani-security' file 'references/security-checklist.md'
  source is missing`. Those five are the five that answer 404 now.
- For the six that did write `:latest`, the read-back still called them stale. `steward:latest` was
  written at `09:08:18` (that timestamp is what the tag serves now) and the read at `09:10:28`
  answered `last-modified=Sun, 29 Nov 2026 21:18:10 GMT`. The run ended `0/22 tag(s) satisfied`,
  `failed_calls=16`, `freshness=red`, `ERROR: publish failed for agents: developer documenter
  guardian indexer janitor operator planner reviewer scaffolder steward tester`.

The same single read cost the fleet its next publish. Job `98688` (`19611`, 2026-12-05 20:18Z)
published `chromium:5d4eb1b9` — rig exited 0, `failed_calls=0`, `writing card :5d4eb1b9` at
`20:27:26.123Z` — and the read-back at `20:27:28.189Z` answered `status=404 verdict=absent`, so the
job ended `freshness=red`. That tag now serves `200` with `last-modified: Sat, 05 Dec 2026 20:27:26
GMT`: the write landed two seconds before the read that could not see it, and `publish-agents` was
skipped because the job it needs had failed. A red *verdict* is not a red *publish*, and the pipeline
cannot tell them apart.

The last line a human reads about that red cannot say what happened either. `default-branch` job
`98904` printed:

```text
last-red=19611 publish-chromium (no count: no error summary in the trace) 5h34m ago
```

The trace holds a failure line — `ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag` — and
the reader's own error pattern does not match a line that begins `ERROR:` (see `RESEARCH.md`;
counted against the fetched trace: 1 such line, 0 matched). This is the second night in a row the
line says the numbers are missing while they are present (steward review 2026-12-04, finding 2).

## Solution

A publish ends by proving what the fleet will pull. Each tag the run wrote is read until it answers
or a bounded settle window passes, every role's `latest` is asserted after the loop and repaired once
if it is gone, and a red default branch names the error its trace carries.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one verdict, one assertion, one reader line in three existing scripts — no schema, no new job, no new secret.

## User Stories

1. As the steward reading a red default branch, I want the publish check to re-read a tag before it calls it missing, so a write that landed two seconds earlier does not red the branch and cost the day's fleet publish.
2. As an operator, I want every role's `latest` proven to resolve after each publish, and repaired when it is not, so no role is left with no tag to start from.
3. As an agent woken on a red default branch, I want the line to quote the error its trace carries, so I know what to fix without opening the job.

## Implementation Decisions

- **A verdict is provisional until the settle window ends.** A tag whose answer is not one of the
  final states (`moved`, `already-published`, `unchanged`) is re-read inside `--settle-s` (default
  300) with capped exponential backoff, and the printed line carries what it took (`absent after 4
  reads over 45s`). `absent` after the window stays final, and so does `stale`. The existing
  `--skew-s` tolerance is not widened: it compares the run's start with the tag's timestamp, and this
  is about the registry answering an older value, not about clocks.
- **The publisher asserts the fleet's inventory.** After its per-role loop, the same script reads
  `agents/agency-<role>/tags/latest` for every role it intended to publish and prints one line —
  `latest 11/11` or `MISSING agency-developer:latest (404)` per role. A missing tag gets one
  re-publish of `latest` for that role and one re-read; still missing is a red job with the role
  named. This is a read of the endpoint the check already reads, with the token it already has, and
  the repair is the same publish call the loop already makes.
- **The catalog is shared state.** A layer publish rewrites it, so the same inventory assertion runs
  after the layer run too; it is written once and runs in both jobs rather than being duplicated.
- **A verdict failure and a publish failure stay distinguishable.** The job's own exit status keeps
  meaning "a tag this run wrote is not being served"; the inventory line means "the fleet cannot pull
  this role". Neither is allowed to be the only signal.
- **The default-branch reader counts a bare `ERROR:` line.** The error pattern also matches
  `ERROR: …`, with the runner's closing `ERROR: Job failed` still excluded. The trace excerpt in
  `RESEARCH.md` is the fixture shape.

## Testing Decisions

- The settle path is observed at the freshness check's existing injected-fetch seam: a fake that
  answers `404` twice and then `200`, with the sleep injected, asserts the final verdict and the
  `reads=N over Ms` text. The check's tests already separate the fetch from the decision, so no new
  seam is needed.
- The inventory assertion gets one test over a fake client that lists ten of eleven role tags,
  asserting the named `MISSING` line and exactly one re-publish for the missing role.
- The reader gets one test over a captured trace excerpt whose only failure is `ERROR: ABSENT …`,
  following the existing trace fixtures, plus the existing epilogue case to prove it is still
  excluded.

## Out of Scope

- **rig's archive errors.** `layer 'base' source directory is missing` and
  `osmani-security … source is missing` come from `rig publish` in `slopkit/rig`; this spec makes
  their result visible and repairable, not their cause fixed. The round that fixes them belongs to
  the rig lane.
- **Who is woken for a red default branch.** That is `agency!236`, still open.
- **Why the catalog lost five `latest` cards.** This spec asserts the fact after every publish
  instead of explaining a rewrite inside rig.
- **The image tag scheme** (commit tags beside `latest`) and Rig's pull policy. Changing either is a
  larger decision than the evidence here supports.
- **Widening the merge or pipeline gates.** No label, status, or merge rule changes.

## Further Notes

Evidence for every number above, with the commands and timestamps that produced it and the primary
sources this decision rests on, is in [RESEARCH.md](RESEARCH.md) beside this file.

The reason this is a spec and not a one-line patch: the three defects share one belief — that a
single successful call is evidence of a finished effect. A settle window, an inventory read and a
trace reader are the same correction in three places, and shipping any one alone leaves the fleet
able to be blocked by the other two.
