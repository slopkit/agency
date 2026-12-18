---
title: The nightly run names a role the code declares and the forge does not have
status: "status::draft"
kind: task
spec: steward-a-roster-nobody-asserts
source_mr_iid: 292
split_from_mr_iid: 292
mr_iid: 322
---
# The nightly run names a role the code declares and the forge does not have

**Outcome:** the daily maintenance pipeline asserts every role the identity catalog declares against the forge's live users and access ladder, printing one roster line in its trace and keeping one ledger issue that names each role declared and absent, or declared above its live level; the job stays green for findings and exits non-zero only when the roster cannot be read.
**Spec:** `.slopkit/specs/steward-a-roster-nobody-asserts/SPEC.md`.

## Problem and evidence

`bot-indexer` is declared in the identity catalog with an avatar, an agent flake, a documented daily lane, and a `KIT_TOKEN_INDEXER` variable, and the forge has no such user: `GET /users?username=bot-indexer` returns `[]` and the group's eighteen members carry every other declared role and not it. Nothing says so. The nightly `stalled-merges` report (`report-stalled-merges: read=2 approved=2 pages=2 merged-since=7 closed-since=0 lanes=6 lane-findings=1 lane-unjudged=0`) counts only things that exist, so a role that never existed produces none of its numbers. The two jobs that could catch the gap, `kit:ensure-identities` and `kit:check-agent-access`, are manual and `allow_failure: true`, and neither has a run anyone can point at. The gap was found by reconstructing it from members, session history and stub jobs.

## In scope

- A read-only job on the existing daily maintenance schedule, gated like the other nightly reports, that prints one line per role the identity catalog declares: whether the user exists and whether its live access ladder (group level plus each declared direct project grant) equals what the code asks for.
- Findings: a role declared and absent, or declared above its live level. A surplus (live above declared) is a note on the line and never a finding.
- One ledger issue in this project — opened on the first bad run, updated when the finding set changes, closed by the first clean run — carrying the same lifecycle as the `stalled-merges` ledger. A clean run opens no issue.
- Best-effort variable presence: a group variable the credential cannot read prints `unknown`, never `missing`, and never fails the run. No variable value appears in output.
- The job stays green for any finding and exits non-zero only when the roster itself cannot be read.

## Out of scope

- Minting users, granting membership, changing access levels, rotating tokens, or any other write besides the ledger issue. That stays the manual `kit:ensure-identities` job.
- Making the manual access checker fail-on-drift behaviour the nightly rule, or changing what it reads.
- Which lanes a project runs (the schedule-row spec `!274`).
- The indexer's knowledge base and check catalog (`!283`).
- Documentation pages beyond what the code's own comments already carry.

## Risks and unknowns

**The variable read needs a wider credential than the membership read.** The nightly token is the group access token, which reads members but not group variables. The check is a stub where the variable endpoint answers 403: the line prints `unknown`, the run exits 0, and nothing reads a value into the trace.

**Username search can return a partial match.** The lookup is case-insensitive and includes bot users, but a query can match a different username by substring. The check is a response containing a different username starting with the queried one: absence, not presence.

**Group membership is paginated.** `/groups/:id/members/all` returns one row per user at the highest level, and today's eighteen entries fit one page. The check is a stub with more than one page of members: every declared role is still found.

**An unreadable roster must not close the ledger.** A failed user or member read leaves the check unable to judge, and closing the issue on that run would erase a finding behind a credential problem. The check is a stub returning 5xx on the member read: exit non-zero, issue untouched.

## Dependencies

None.

## Approach

The declared side is the identity catalog and the same per-role access ladder the minter iterates (`accessForRole`), never a second hand-kept list. The live side is read the way the existing access checker reads it — exact username lookup, the inherited group member list, one project member read per declared direct grant — sharing that seam rather than opening a second HTTP path. The check is its own nightly report script beside `stalled-merges`, reusing its ledger-issue pattern (open, update on set change, close on clean) and its maintenance job shape. Rejected: a mode on the manual access checker, which fails on both directions and exists for a person to run; and folding it into the steward's session, which an outage that breaks the forge would silence along with the check.

## Acceptance criteria

- Every role the identity catalog declares appears as one line in the job trace, naming whether its user exists and its live versus declared group level (and any declared direct project levels).
- A declared role whose username lookup returns no user is marked absent on its line, named in the ledger issue, and the job exits 0.
- A declared role whose live group or direct project level is below its declared level is a finding on its line and in the issue.
- A role whose live level is above declared is noted in the trace and not named as a finding in the issue.
- A group variable the credential cannot read reads `unknown`, never `missing`, and no variable value appears in the trace or the issue.
- The first bad run opens one ledger issue in this project; a run with an unchanged finding set adds no comment and no second issue; a changed set updates the issue; the first clean run closes it and opens nothing.
- When the users lookup or group members read fails, the job exits non-zero and leaves the ledger issue as it was.
- The job runs only on the maintenance schedule gate and never in a merge-request pipeline.

## Proof

- Unit tests through the HTTP seam the other nightly reports use, covering: present at declared level, absent, live above declared, unreadable variable, partial-username match, paginated members, and a failed roster read. They assert the printed lines, the issue create/update/close payloads, the exit codes, and that a stubbed variable value never appears in the output.
- A CI job test that pins the schedule gate, the command, and the runner shape against the existing nightly-job test, and `npm test` green.
- The next scheduled maintenance run on `main`: its trace carries the roster lines (with `bot-indexer` named absent until it is minted) and the ledger issue exists when there is a finding.

## Open decisions

- Whether the job runs only in this project's nightly maintenance pipeline or also ships in the shared CI template for child projects. The spec places it beside this project's nightly reports.
