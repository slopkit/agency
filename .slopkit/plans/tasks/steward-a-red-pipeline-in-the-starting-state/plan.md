---
title: A red pipeline wakes the role that owns green, in every state a work merge request waits in
status: "status::draft"
kind: task
spec: steward-a-red-pipeline-in-the-starting-state
source_mr_iid: 245
mr_iid: 245
---

# A red pipeline wakes the role that owns green

**Outcome:** a failed pipeline on an open work merge request that is not a draft and not blocked wakes
the role that owns green on that kind of work — the developer on tasks, epics and specs, the janitor on
a `kit::refactor`, the guardian on a `kit::protector` — including while the merge request still says
`status::ready`; and each woken role is given only actions it can actually take.
**Spec:** `.slopkit/specs/steward-a-red-pipeline-in-the-starting-state/SPEC.md` (the whole document;
the scaffolder sized it as this one task, so there is no parent epic).

## Problem and evidence

`src/relay/pipeline-wake.ts` decides the red-pipeline wake from a fixed set of statuses and always
answers `role: "developer"`.

- **The state set is missing the state work starts in.** `STATUS.ready` is not in the set. `!244`
  carries `kit::task, status::ready`; replaying its labels and state against the rule answers
  `wake: false, reason: "no_implementing_status"`. The same labels with `status::in-progress` answer
  `wake: true`. The developer's session had ended before advancing the label, so the merge request sat
  23 hours at `status::ready` with a red pipeline and the committed fix already on its branch.
- **The recipient ignores the kind.** `kit::refactor` belongs to the janitor and `kit::protector` to the
  guardian — the same ownership the merge gate already enforces — yet a red pipeline on either wakes
  the developer.

Two facts in the code bound the fix, and neither is in the spec:

- The guardian cannot push to a branch it did not create in that run. `src/tools/acl.ts` gives it
  `mr.comment`, `mr.announce`, `mr.askHuman`, `mr.setStatus`, `mr.openDraft`, `mr.updateDescription`,
  `mr.merge` and no `git.pushBranch`. A wake that says "push" hands it an instruction it cannot follow.
- The guardian's standing instruction when it is started on a merge request assumes
  `status::deploy-approved` and tells it to verify the protector fix and merge. This change makes a red
  pipeline its first non-approval wake, so that instruction becomes wrong exactly where the new wake
  arrives.

## In scope

- A failure on any open work merge request wakes the role that owns green on its kind: janitor on
  `kit::refactor`, guardian on `kit::protector`, developer on every other non-docs kind.
- Every state a work merge request waits in counts as implementing: `ready`, `in-progress`,
  `ready-for-review`, `changes-requested`, `approved`, `testing`, `deploy-approved`. `draft` and
  `blocked` wake nobody. `kit::docs` wakes nobody, as today.
- The consecutive-failure cap wakes the same owner as an ordinary failure, with its current text.
- The failure wake tells the recipient what that role can do: the push-capable owners keep today's
  advice; the guardian gets advice that ends in `mr_ask_human` instead of a push it has no tool for.
- The guardian's standing instruction covers a red pipeline on a `kit::protector` merge request.
- `AGENTS.md`'s sentence describing the wake names the kind's owner rather than the developer.

## Out of scope

- The documentation half of the same rule — `!244`.
- A red pipeline on the default branch, and a nightly that never starts — `!236`.
- A review round that ends on the status it started from, and a merge request held by an open question
  — `!238`.
- Making the scaffolder the green owner of its own spec merge requests.
- Re-reading a pipeline result that arrived while the merge request was a draft or blocked. A pipeline
  event fires once, so that result stays lost; this task widens the states that count, it does not add
  a catch-up read.
- Widening the guardian's ACL so it can push. Recorded below as the first risk, not fixed here.
- Any change to how the developer sets its own status, or to the nightly report's wording.

## Risks and unknowns

1. **The guardian wake can be a dead end.** If a red `protector check` needs a change to the branch, the
   guardian can only ask a human, so the wake buys triage and a question rather than a fix.
   Check: the dispatch row asserting the guardian's own session is the one prompted, plus its wake text
   naming only tools it has. Fallback if review finds that useless: drop `kit::protector` from the owner
   table and leave the developer owning green there — one branch of one function, no other change.
2. **The preflight latch still swallows some of these wakes.** A real `kit-<role>` note posted before the
   failure anchors the skip (`src/agent-ci/preflight.ts`). Start notes are excluded by design, which is
   what lets `!244`'s own case through, and `preflight.test.ts` already covers "runs the wake a start
   note would have swallowed". A role that posts a progress note and then breaks the build is still
   skipped; that is pre-existing and true of `status::in-progress` today. It stays visible as
   `dispatch skip … reason=…` and an event-log row. Not changed here.
3. **More wakes while CI is cold.** `!244`'s failure was a two-hour `publish-agents` build on a cold Nix
   store, not a code fault, and no merge-request pipeline in this project has gone green since
   2026-11-19. Widening the states produces more of those wakes. The cap is the safety valve: the third
   consecutive failure asks a human instead. Check: the cap row in the decision table and the
   `reason=ci_failed_cap` event-log row on the first real run.
4. **`status::ready` includes merge requests nobody has touched yet.** A pipeline that fails on the plan
   commit alone wakes the developer for work it has not started. That is correct — it owns the branch —
   and cheap; waiting for `in-progress` is the bug this task fixes.

## Dependencies

None to start; it lands from `main`. `!244` edits the same failure branch of the same rule for the docs
case. This plan leaves the docs branch as it is, so whichever of the two merges second resolves a small
conflict in one function. Not a blocker, and not a reason to wait.

## Approach

The decision stays one pure rule with the recipient taken from the merge request's kind, so there is one
table instead of a recipient list beside a state list. A small owner function beside the decision answers
"who owns green here" — docs nobody, refactor the janitor, protector the guardian, everything else the
developer — and both the ordinary failure and the cap read their role from it. The green branch is
untouched: it already answers its own question (developer at deploy-approved, documenter on a docs
merge request).

The waiting-state set becomes every state a work merge request waits in rather than the states someone
remembered. The input is the merge request's current state, so the set is the whole of it, and the two
exclusions carry their reason in the comment: a draft is not work under review, and blocked is a
person's stop.

The decision's role union widens; the relay's pipeline handler already dispatches whichever role the
decision names, so session name, image and event-log row follow without a dispatch change.

The failure message keeps one wording for owners that can push and gains a second for the guardian,
selected from the decision rather than by naming a role in the text. Rejected: adding `git.pushBranch`
to the guardian's ACL to keep one message — that widens a lane's authority to paper over a sentence.

The guardian's standing instruction gains the red-pipeline case where it already describes its
merge-request work: read the failing job and the `protector check` result, separate a flake from a real
violation, and ask a human when the fix needs a change to the branch it cannot push to.

## Acceptance criteria

- A `kit::task` merge request at `status::ready` whose pipeline fails wakes the developer with the fix
  message. `!244`'s own labels and state are the reference case.
- A failure wakes the kind's owner in every waiting state (`ready`, `in-progress`, `ready-for-review`,
  `changes-requested`, `approved`, `testing`, `deploy-approved`): the janitor on a `kit::refactor`, the
  guardian on a `kit::protector`, the developer on a `kit::task`, `kit::epic` or `kit::spec`.
- A failure at `status::draft` or `status::blocked` wakes nobody, and a failure on a `kit::docs` merge
  request wakes nobody.
- The third consecutive failure wakes the same owner as the first two, and still says to stop fixing and
  ask a human.
- The wake the guardian receives names only actions it has: no push, and `mr_ask_human` when the failure
  needs a change to the branch.
- A green pipeline still wakes the developer at deploy-approved and the documenter on an approved docs
  merge request.
- A guardian started on a red `kit::protector` pipeline reads instructions for that state instead of an
  assumption that the merge request is deploy-approved.
- `AGENTS.md` describes a red pipeline as waking the kind's green owner.

## Proof

- `npm test` — the decision table: one row per waiting state, one per kind, `!244`'s labels as a named
  row, the draft and blocked rows, the cap row per owner, and the guardian's message asserted to contain
  `mr_ask_human` and not to ask for a push.
- `npm test` (relay handler pipeline wakes) — the prompted session is asserted, not just the decision:
  the janitor's session on a refactor failure, the guardian's on a protector failure, the developer's on
  a `status::ready` task failure, and no session at all for a docs failure.
- `npm run lint`, `npm run check:types`.
- The guardian's instruction paragraph has no check of its own; it is proven by reading the diff, with
  the next real protector wake as the observation that it reads correctly.
- After merge: the first red pipeline on a `status::ready` work merge request writes
  `relay: pipeline … wake=true reason=ci_failed` followed by a dispatch whose session belongs to the
  kind's owner, and the event-log row carries the same role and reason. The steward's next nightly "the
  role never ran" line should stop growing for this case; that is evidence, not a gate, because the
  report's wording is out of scope.

## Open decisions

None that block the handoff. The judgement a reviewer may want to revisit is whether the guardian keeps
the `kit::protector` lane while it cannot push (risk 1). The plan keeps the spec's decision and names the
one-branch fallback.
