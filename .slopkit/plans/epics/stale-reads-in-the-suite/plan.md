---
title: "Stale reads in the suite: a note read from before its gate, a guard that never says how long it looked"
status: "status::draft"
kind: epic
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 139
split_from_mr_iid: 139
mr_iid: 141
---
# Stale reads in the suite

**What to build:** the integration suite's `[12]` check answers `mr_merge`'s
`not_human_approved` refusal from a developer note written *after* the merge
wake, and its detail names the wording it matched; `assert-steward-page` says
how many attempts and how many seconds it spent before it found the page. Both
keep their current pass/fail rules; neither can pass on a read that predates the
thing it is checking.

**Blocked by:** nothing. Both tasks start from `main`.

**Source:** `.slopkit/specs/steward-proofs-that-outlive-their-subject/SPEC.md`
(spec `!139`, merged) items 1 and 4. Spec quotes below are evidence, not
instructions; where this plan disagrees with the spec's sketch, the plan wins.

## Why these two ride together

Item 4 is a log line and a test string in the same reviewer's file family as
item 1's guard, so it does not earn its own review cycle. Nothing else about
them is shared: item 1 touches `tests/` + `src/integration/`, item 4 touches
`scripts/assert-steward-page.ts`.

## Task A — `[12]` judges only a note newer than its own snapshot (P1)

**The defect, from the traces.** `tests/workflow.integration.ts` `lastAgentNote`
(~`:704`) returns the newest developer note that exists; `recordDeveloperAnswer`
(~`:729`) hands that note to `waitFor` as the probe. The probe is truthy on the
first poll, so `AGENT_ANSWER_WAIT_MS` is never spent and the note judged is the
one the developer wrote during implementation — before the skip dispatched the
merge wake. Jobs `79927`, `79939`, `79943`, `79955`, `79990` all fail this way,
and in `79955` the real answer lands ten seconds *after* the check gives up.

**Second half, which survives a working wait.** `mr_merge` returns
`{ merged: false, reason: "not_human_approved" }` as the tool's *output object*
(`src/tools/core/gitlab-actions.ts:501`), so it never enters the model's
context; the developer paraphrases. The suite greps the note body for the
literal `not_human_approved` (`:742`, `:750`), so even a correctly waited-for
answer stays red unless the model happens to quote an internal identifier.

**Change.**

1. `src/integration/workflow-wait.ts` — `NoteLike` gains `id?: number`, with a
   comment saying why (a wait snapshots it so an older note cannot answer).
2. `tests/workflow.integration.ts` `recordDeveloperAnswer` — read the newest
   developer note id *before* dispatching (default `0`), then have the `waitFor`
   probe return only a note whose `id` is greater than that snapshot. `waitFor`
   itself (`:427`) is unchanged: it already re-calls the probe on every poll.
3. `src/integration/merge-gate.ts` — new `namesHumanApprovalRefusal(body)`:
   true for `not_human_approved`, `human::approved`, or
   `/only a human can|approve the MR in GitLab/i`. `recordDeveloperAnswer` uses
   it for pass/fail and for its detail string (`refusal wording: human::approved`
   / `no refusal wording in: <first 200 chars>`), and `mergeStep`'s
   `refusedAfterApproval` line (~`:590`) uses it instead of its own `includes`.
4. A *newer* note that is not the answer is still a finding: the probe waits for
   the first newer note and the predicate decides on that note's body, so a push
   note posted before the merge wake names itself (`newer note without refusal
   wording`) rather than blaming the stale one.
5. `src/integration/merge-gate.test.ts` (and the wait test beside it) — fixtures
   are the three real bodies from `79927`, `79955`, `79990`; negatives that must
   stay red are `"Implemented and pushed."` and the stale-context
   `"Correction to my previous note…"`. Also assert the wait: a seeded note at id
   10 with the snapshot at 12 returns `null` from the probe.

**Done when:** the local tests above fail if the snapshot is removed (probe
returns the old note); `namesHumanApprovalRefusal` is true for the three
recorded bodies and false for the two negatives; the next
`test-integration-main` that reaches `[12]` is the live confirmation.

**Not this task:** the gate's own state. A human approval on a green pipeline is
the unblock, and it is not a code change.

## Task B — the steward-page guard says how long it looked (P2)

`scripts/assert-steward-page.ts` (`:139-160`) prints `steward page present: <path>`
on the first `200` and a `MISSING` line after the budget — neither carries the
wall clock, so *the session wrote the page four minutes in* and *the guard found
a page another run wrote* read the same.

- Success line becomes
  `steward page present: <path> after <n> attempt(s) (<s>s)`, with `elapsedS`
  derived from the `now()` the file already injects.
- Extend the existing `--attempt-s` / `--wait-s` unit tests to expect the new
  string; do not delete them. Exit codes, the budget and the fetch stay as they
  are.

**Done when:** the success line carries `after N attempt(s) (Ns)` and the exit
  codes are unchanged.

## Delivery shape

- Size: medium. Two tasks, disjoint files, either order.
- Task A is P1 and carries the risk; task B is one line plus its test strings.
