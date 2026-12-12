---
title: A role declared in code and absent from the forge reads exactly like an idle one
kind: spec
mr_iid: 292
---
# A role declared in code and absent from the forge reads exactly like an idle one

Steward review, 2026-12-10 (pipeline `19983`, scheduled 02:03:15Z, sha `90ffe98d`). Tonight's
`stalled-merges` and `cleanup-projects` jobs read first; the seven days to 2026-12-09; all nine open
`kit::*` merge requests; the group member list, the four schedule rows, the last pipeline on `main`,
and seven days of sessions for every role. Nothing here changes a merge request, a label, or a secret.

## Problem Statement

The agency declares twelve agent identities in code — scaffolder, planner, developer, reviewer,
tester, documenter, guardian, janitor, steward, indexer, operator, debugger — each with an avatar and
a `KIT_TOKEN_<ROLE>` variable in [the identity catalog](../../../src/agents/identities.ts), and every
role but the still-future debugger with an `agents/agency-<role>` flake and a documented job. The
forge holds eleven of them.

`bot-indexer` ("Ada") is declared in [the identity catalog](../../../src/agents/identities.ts) with
its avatar file present, it has an
[agent flake](../../../agents/agency-indexer), and
[docs/maintenance-checks.md](../../../docs/maintenance-checks.md) describes its daily lane, the
`bot-indexer` user, and `KIT_TOKEN_INDEXER`. `GET /users?username=bot-indexer` returns `[]`, and the
group's member list — eighteen entries, every other declared role present, including `bot-debugger`
from the same array — has no entry for it. The role has never existed, so its lane has never run: no
indexer session in the seven days the session ledger returns, no page in the knowledge base it exists
to keep true, no `kit:indexer-review` row in this project or in `slopkit/rig`, `slopkit/ui` or
`slopkit/cram`.

Nothing says so. Tonight's report, job `100900`:

```text
report-stalled-merges: read=2 approved=2 pages=2 merged-since=7 closed-since=0 lanes=6 lane-findings=1 lane-unjudged=0
```

Every number counts something that exists: merge requests in review, lanes holding a role that should
have acted. A role with no user produces no merge request, no lane, no session, and no page, so its
absence is the one thing that cannot appear. The two jobs that could catch or close it are both
manual and both `allow_failure: true` — `kit:ensure-identities` mints, `kit:check-agent-access`
compares the access ladder — and neither has a run anyone can point at. Reconstructing the gap tonight
took four API reads and a week of session history, and the answer is still "probably never minted"
rather than a line in a report.

The cost is not the missing role by itself. It is that adding a role to the code has no observable
completion, so "declared" and "running" are two lists nobody compares, and the review that finds the
difference finds it by accident.

## Solution

The nightly maintenance run asserts the roster it can see: for every role the code declares, one line
on whether the user exists and whether its access ladder — the group level plus any declared direct
project level — equals what the code asks for, printed with the other nightly reports, and one issue
that names the role when one is declared and absent. The job itself stays green. A credential that
cannot read a group variable is printed as unreadable, never as missing, so a permission problem
cannot masquerade as an unminted agent.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one read-only pass, one line per deviation, one ledger issue when something is wrong,
  one job on a schedule that already exists; it adds a report line and a test, not a surface.

## User Stories

1. As the person who adds a role to the code, I want the next nightly run to name it as unminted, so
   the rollout is a named finding someone acts on instead of a checklist someone remembers.
2. As the steward, I want the roster line in the report I already read every night, so a role that
   never ran is a named fact rather than a reconstruction from members, sessions and stub jobs.
3. As an operator, I want a credential that cannot read a variable reported as unreadable, so a
   permission problem never looks like a missing agent.
4. As the reviewer of an access change, I want live membership compared against the declared ladder,
   so a merged access fix that was applied by hand and never applied shows up the next night.

## Implementation Decisions

- The declared roster is the code's own catalog: the identity list and the per-role access levels.
  Nothing hand-kept is added, because a second list is the drift the check exists to catch.
- Existence is read by username lookup; an empty answer is absence. Username search is
  case-insensitive and bot users are not filtered out, so an empty answer is conclusive.
- Membership is read the way the existing access checker reads it: the inherited group member list
  gives one entry per user at the highest group level, and each declared direct project grant is one
  read. Both are compared as numeric levels against the declared ladder.
- A gap (declared above live) is a finding: it appears in the line and in the issue. A surplus (live
  above declared) is printed as a note only: the declared ladder is the minimum each role needs, and
  an extra grant is a human decision the check reports rather than reverses. The manual access
  checker still fails on either direction; this job reports instead of failing.
- The nightly job is green whatever the roster says. It exits non-zero only when the roster cannot be
  read at all, which is a broken check rather than a finding. Findings go to one issue in the
  project — opened on the first bad run, updated when the set changes, closed by the first clean run
  — the ledger shape `stalled-merges` already uses.
- Variable presence is best effort: an unreadable answer prints `unknown` and never fails the run,
  because the credential that reads members does not read group variables. No variable value is ever
  read into output, and nothing is minted, rotated or written.
- The assertion runs as its own job on the existing daily maintenance schedule rather than inside the
  steward's session: a check an agent runs on itself is skipped by the same outage that makes it
  worth having, and the schedule already carries the gate variable the job needs.

## Testing Decisions

Stub the HTTP seam the existing report scripts already use and drive the four answers the check must
distinguish: a role present at its declared level, a role absent, a live level above a declared one,
and a variable the credential cannot read. The test asserts the printed line and the issue body — a
surplus is a note, an absence and a gap are findings — and that the run stays green for all four. It
also asserts that the run exits non-zero when the roster itself cannot be read, and that no variable
value appears in the output. One seam, the same one the other nightly reports test through.

## Out of Scope

- Minting identities, granting membership, or applying access levels. That is the manual
  `kit:ensure-identities` job, and the 2026-10-14 review already proposed making it automatic; this
  spec asserts reality, it does not repair it.
- Schedule rows and lane reconciliation: which lanes a project runs is the subject of the open spec
  in `!274`. A row without a user still cannot run, which is why this comes first, but the rows
  themselves are not re-proposed here.
- Token rotation, scope, and expiry of any credential.
- The indexer's knowledge base and its check catalog (`!283`).

## Further Notes

- Considered and rejected: reading the declared roles from the docs. The docs already promise the
  indexer's lane and its user, and the promise was true in prose for eight weeks while the user did
  not exist; the roster must come from the list the minter iterates.
- Considered and rejected: failing the run for an unreadable variable. It would red every night on a
  credential the maintenance token does not hold, which teaches readers to ignore the line.
- Considered and rejected: promoting the existing manual access checker onto the schedule instead of
  adding a roster job. It would put its any-direction drift rule on the nightly run, where a live
  level above declared is a human grant rather than a failure; the roster line asks the narrower
  existence-and-gap question.
- Decided with the owner (2026-12-12): findings file an issue and the nightly job stays green, the
  `stalled-merges` style, rather than failing the run. A red nightly job that stays red until someone
  mints an account is a job people mute; the issue is the durable record, and the job is the proof it
  ran.
- Observed tonight and not proposed as work: `!272` is 164 h at `status::deploy-approved` with a
  conflict and the re-drive has escalated it to a person (`attempted 2026-12-06`); `!288` sat 22 h at
  `status::approved` with the tester never dispatched, and the re-drive sent it tonight; `!280`
  carries a review note signed by `bot-janitor` under a `SlopKit Reviewer` heading. Each is evidence
  for a later review, not a fifth spec today.
