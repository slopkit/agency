---
mr_iid: 245
---
# A red pipeline in the state a task starts in wakes nobody

Steward review, 2026-11-22 (pipeline `18282`, scheduled 02:03 UTC). Evidence for the seven days to
2026-11-21, tonight's `stalled-merges` and `cleanup-projects` jobs read first, every open `kit::*`
merge request read, and the relay's own wake rules replayed against this project's merge requests.

## Problem Statement

The developer does its whole implementation while its merge request still says `status::ready`, and
the relay treats that state as "nobody is implementing here". So the pipeline its first push
triggers can go red and nothing is woken: not the developer that pushed it, not anyone else.

`!244` — the steward's own 2026-11-21 spec, downgraded in place to a task — is the evidence:

- `02:08:26` the scaffolder opens it as a draft spec; `02:10:29` it retypes it to `kit::task`, same
  branch, and leaves it at draft; `02:13:08` the planner marks it `status::ready`.
- `02:13:32` the developer posts its start note. `02:19:09` it pushes `d25a9ea6`, which creates
  pipeline `18221`. `03:02:52` it writes the execution block into the MR description.
- That pipeline's `publish-agents` dry-run build is killed at the two-hour budget at `04:20:47`, and
  pipeline `18221` is red at `04:20:53`.
- The label history of `!244` holds three events and stops at `02:13:08`: `status::ready` was never
  replaced by `status::in-progress` or `status::ready-for-review`.

The developer's session ended without advancing the label, so `!244` has sat at `status::ready` for
23 hours with a red pipeline and a committed fix on the branch. Tonight's scheduled report says:

```text
lane !244 status::ready developer 23h
3 work merge request(s) with a status role that never ran
```

Replaying the relay's failure rule with the labels `!244` actually carried at `04:20:53` answers
`wake: false, reason: "no_implementing_status"`. The same rule with `status::in-progress` on the
same MR answers `wake: true, role: "developer", reason: "ci_failed"`. One label, three hours of
debugging that never happened, and a day of a merge request sitting still.

This is not a habit of one session. `!234`, which shipped on 2026-11-16, shows the normal shape: the
planner set `status::ready` at `18:54:48`, and the developer set `status::in-progress` at `19:32:47`
and `status::ready-for-review` five seconds later. The whole implementation — and so the first push,
and so the first pipeline result — happened in the state the failure rule does not count. A session
that dies before its final two label calls leaves an MR whose only red-pipeline wake can never fire.

The same rule also names the wrong owner for one kind of work. On a `kit::refactor` merge request the
janitor owns green; the failure rule wakes the developer for it, because it decides the recipient
from a fixed list of statuses rather than from the kind of merge request.

## Solution

A failed pipeline on a work merge request wakes the role that has to make it green. That is the
developer on a task or epic, and the janitor on a refactor; the states it recognises cover the whole
range a work merge request waits in, starting with `status::ready`, which is where every task's first
push happens. A draft, a merged or closed request, and a documentation request (which the open
`!244` covers) are unchanged.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one decision table in one pure rule, with the role taken from the kind instead of a
  second hard-coded list.

## User Stories

1. As the developer that pushed a fix and then lost its session, I want the red pipeline my own push
   created to wake me, so the merge request does not wait a day for a person to notice it.
2. As a janitor, I want a red pipeline on my refactor woken to me and not to the developer, so the
   role that touched the branch is the one that fixes it.
3. As the steward reading the nightly report, I want the report's "the role never ran" line and the
   wake rule to agree about who owes the next move, so a stall is a fact rather than a guess.

## Implementation Decisions

- The failure rule keeps its current shape: a pure decision fed the MR's labels, its state and its
  leading run of failed pipelines, with the three-failure cap and its "ask a human" message
  unchanged.
- The recipient is decided by the merge request's kind: a `kit::refactor` is the janitor's, any other
  work merge request is the developer's. The decision grows that one role value rather than
  inventing a second rule.
- "Implementing" means every state a work merge request waits in: `ready`, `in-progress`,
  `ready-for-review`, `changes-requested`, `approved`, `testing`, `deploy-approved`. `draft` still
  wakes nobody, because a draft is not work under review yet.
- The documentation branch of the rule is out of this change; `!244` is open on it and merging both
  would produce a conflict for nothing.
- The wake message stays role-neutral and its advice stays "fix it, push, and wait; if the failure is
  not yours to fix, ask a human".

## Testing Decisions

The rule is already pure and tested through that seam; the change belongs in the same table-driven
test. The case worth pinning is the one that was missing: each state a work merge request can wait
in, against each kind, asserting the recipient and whether anything is woken at all — including
`ready` on a task (developer), `ready` on a refactor (janitor), `ready-for-review` on a refactor
(janitor, not developer), and `draft` (nobody). Replay `!244`'s own label set and state as one of
those rows, so the regression has the date it was found.

## Out of Scope

- The documentation half of the failure rule (a `kit::docs` request whose red pipeline wakes nobody)
  — `!244`, open since 2026-11-21.
- A red pipeline on the default branch, and a nightly that never starts — `!236`, open since
  2026-11-17.
- A review round that ends on the status it started from, and a merge request held by an open
  question — `!238`, open since 2026-11-19.
- Why `!244`'s pipeline was red at all: the `publish-agents` dry-run build of `agency-developer` ran
  past its two-hour budget from a cold Nix store. No MR pipeline in this project has gone green
  since 2026-11-19, which is a CI budget and runner-capacity question, not a wake question. It
  makes the wake noisier, not less necessary.
- Any change to how the developer sets its own status, or to the nightly report's wording.

## Further Notes

The alternative considered and rejected: derive the recipient from the label rule that already picks
the role for dispatch. It reads well, but that rule answers "who owes the next move" — the reviewer
at `ready-for-review` — while this question is "who owns green", which stays with the role that
touched the branch. Two questions, two answers; the kind is the honest input for the second.
