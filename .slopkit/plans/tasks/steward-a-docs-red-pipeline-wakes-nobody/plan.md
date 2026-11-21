---
title: A docs merge request whose red pipeline wakes nobody
status: "status::draft"
kind: task
mr_iid: 244
---

# A docs merge request's red pipeline wakes the role that owns its merge

**Outcome:** a `kit::docs` merge request whose pipeline fails wakes the documenter, the same role the
green result would have told to merge it, and that wake reaches a session instead of stopping at the
dispatch gate. A promised merge stops waiting on a person noticing two days later.

**Spec:** none. This was opened as a `kit::spec` and ran at spec size; the MR is now the task that
implements it.

## Problem and evidence

`agency!239` is a `kit::docs` merge request that fixes one page and one relay table row. The reviewer
approved it at `2026-11-19T06:36:38Z`; the documenter answered four seconds later that it would merge
once the pipeline was green, then pushed the follow-up commit at `06:52:54Z`. Pipeline `18093` failed
at `test-integration` after 930 s. Not the docs: the job was waiting on a `kit-developer` in a
throwaway `dev-agency` project and lost two of its 34 checks on a session that did not answer.

Forty-three hours later that MR still sits at `status::approved`, `detailed_merge_status: mergeable`,
with a failed head pipeline, and no agent has touched it. GitLab blocks the merge for as long as the
pipeline is red, "regardless of the project setting"
([merge checks](https://docs.gitlab.com/user/project/merge_requests/auto_merge/)), so on a docs MR
the pipeline result decides whether the documenter can merge at all.

Two separate gaps keep that MR silent, and both have to close for the outcome above to be true.

The decision drops the event. `src/relay/pipeline-wake.ts` answers a failed pipeline with
`{ wake: false, reason: "docs_mr" }` before it asks who owns the merge. The relay already receives the
event, since pipeline webhooks fire on every status change, so nothing about delivery is missing here.

The gate would drop the wake even if the decision allowed it. A pipeline wake goes through the same
preflight as a note wake (`defaultPreflight` in `relay/server.ts` feeds `dispatchAgentWork`), and the
preflight latch skips a role that has already posted on the MR with no human label change, human note
or peer status handoff since (`src/agent-ci/preflight.ts`). On `!239` the documenter's own "merge once
green" note is the last agent note, and no human touched the MR after it. Replaying that input through
the real function answers:

```
{ "skip": true, "reason": "kit-documenter already posted at 2026-11-19T06:36:42Z (note #1); no
human status/kit/human label change, MR note, or peer status handoff since — skipping to avoid a
loop" }
```

So widening the rule alone would log `wake=true reason=ci_failed` and then `dispatch skip`, and `!239`
would still be sitting there. The same latch also swallows the green result the documenter was
promised: a role that posts "waiting for the pipeline" is the ordinary case, and the pipeline is
exactly the fact the latch cannot see.

The cost is not one MR. Of eleven `kit::docs` MRs at `status::approved` across the group that night,
six carried a merge-blocking latest pipeline and none could be woken: `agency!239` (`18093` failed),
`rig-analytics!13` (`18086`), `push!7` (`18052`), `cram!41` (`17828`), `skills!3` (`16862`), and
`rig!90`/`rig!89` (`skipped`).

## In scope

- A failed pipeline on an open `kit::docs` MR that the documenter may merge wakes the documenter with
  the existing failure wake. "May merge" is the rule the merge gate already enforces: `status::approved`
  without `kit::preview`, or `status::deploy-approved`.
- The green and red outcomes answer "may the documenter merge this docs MR" through one rule, so a
  later change to the docs merge lane moves both.
- A wake caused by a pipeline result reaches its role even when that role has posted on the MR since.
  The three pipeline reasons (green, failure, failure cap) share this one exception, because the
  latch's own reason for existing is machine notes that re-dispatch a role, and a pipeline result is
  a new fact rather than a repeated one.
- The pipeline wake still carries the prompt preflight builds, with the MR snapshot, notes and
  commits. Only the skip decision changes.
- The failure wake keeps its current cap: after three consecutive failures the role is told once to
  ask a person, and that MR stays quiet until a success or a cap forget, including when the role has
  posted between the failures.
- A docs MR at `status::ready-for-review`, `status::changes-requested`, `status::testing`, or with no
  status still wakes nobody on a red pipeline, and a docs MR with `kit::preview` at `status::approved`
  still waits for deploy approval.
- A note-driven wake keeps the latch exactly as it is today.
- Code MRs keep their wake set (developer on red at every implementing status, developer on green at
  deploy approval). The latch exception changes whether those wakes arrive, not who receives them.

## Out of scope

- The four approved docs MRs whose CI is green or absent and which nobody merged (`skills!6`, `ui!14`,
  `ui!15`, `chat-stack!2`). Their cause is not this rule.
- Red `schedule` and `push` pipelines on the default branch, including the nightly lost on
  2026-11-20. That is `!236`'s subject.
- Retrying a flaky job, or deciding whether a red docs pipeline is retried, fixed, or raised.
- `skipped` and `canceled` results, which stay silent on both kinds of MR.
- The nightly lane wording (`!241`) and the in-memory failure cap that forgets on restart.

## Risks and unknowns

The latch exception is the risky half, because it removes a loop guard for a class of wakes that can
repeat. Two things bound it: GitLab sends one webhook per status transition, so one pipeline result is
one wake, and three consecutive failures already end the loop with the ask-a-person wake. The check is
a docs MR with three leading failures where the role posted after each one: three wakes, the third
carrying the ask-a-person words, then silence.

A redelivered webhook would now prompt the session twice where the latch used to absorb the second
copy. The second prompt lands on a role that has already started, so it costs a turn rather than a
merge. The check is the relay log during the rollout showing one `dispatch` line per pipeline id; if
the log shows repeats, the exception is keyed to the pipeline id instead.

The documenter may not be able to fix the failure (another project's integration test, as in `!239`).
The existing message already ends in "if the failure is not yours to fix, call `mr_ask_human`", and
the check is that a docs wake and a code wake carry the same words, so a later role change cannot make
one of them drift.

Extending the failure outcome to a second role could quietly change the cap. The check is a docs MR
and a code MR with identical three-failure history: each yields one cap wake, then silence with the
cap already notified.

## Dependencies

None. The rule module, its decision table, the dispatch gate and the docs merge lane are all on
`main`, and no other open work touches them.

## Approach

Give the failed branch the docs merge-owner answer the green branch already uses, and let that answer
name the role. The code-MR failure path keeps its implementing-status predicate, because a red
pipeline there is the developer's fix, not its merge. Rejected: a fourth decision reason, which would
duplicate the cap handling and the notification key; and computing the docs branch in the event
handler, which would move the decision out of the pure rules the decision table tests.

For the gate, tell preflight the wake came from a pipeline result instead of teaching it to compare
pipeline ids, so the latch keeps one reason to skip and "new pipeline" stays one fact the caller
knows. Rejected: bypassing preflight for pipeline wakes entirely, which would drop the MR context the
prompt is built from.

## Acceptance criteria

- A failed pipeline on an open docs MR at `status::approved` without `kit::preview` wakes the
  documenter, and the wake is dispatched, not skipped.
- The documenter has already posted on that MR and no human has written since: the wake is still
  dispatched.
- The same input at `status::deploy-approved` wakes the documenter.
- The same input with `kit::preview` at `status::approved` wakes nobody, because deploy approval owns
  it.
- The same input at `status::ready-for-review`, `status::changes-requested`, `status::testing` or
  with no status wakes nobody.
- A green pipeline on a docs MR at `status::approved` without `kit::preview` wakes the documenter even
  when the documenter posted after the last label change.
- A failed pipeline on a code MR wakes the developer at every implementing status, as it does today,
  and the wake arrives even when the developer has posted since.
- With three leading failures and a note from the role after each, a docs MR wakes the documenter
  once per result, the third wake tells it to ask a person, and no fourth wake arrives.
- A wake caused by an MR note still skips a role that already posted, unchanged.
- A docs MR that is merged or closed wakes nobody.
- The failure wake's message names the MR, keeps the fix-push-wait instruction with the ask-a-human
  fallback, and reads the same for a docs MR and a code MR.

## Proof

- The rule's decision table in `src/relay/pipeline-wake.test.ts` gains the docs rows (approved,
  deploy-approved, preview, and each non-mergeable status) beside the unchanged code rows, and
  `npm test` reports both sets passing.
- `src/agent-ci/preflight.test.ts` gains the pair that settles the gate: a pipeline-result wake with a
  prior note from that role is not skipped, and a note wake with the same history still is.
- The dispatch seam (`relay/dispatch.test.ts`) shows a `ci_failed` wake reaching the runtime with the
  preflight-built prompt, next to the existing note-wake skip, so the exception cannot silently
  spread to notes.
- The relay handler test (`relay/server.test.ts`, "pipeline wakes") shows a failed docs pipeline
  triggering `agency-<project>-<iid>-documenter` with a message that names the MR, and the cap history
  producing the ask-a-person message.
- `npm run check:types` passes over the widened role on the failure outcome, and `npm run lint` is
  clean.
- After this lands, a failed pipeline on a real docs MR logs
  `relay: pipeline project=… mr=!… status=failed wake=true reason=ci_failed` followed by
  `dispatch preflight ok … role=documenter`, and a `kit-documenter` note appears on that MR. On `!239`
  that is the evidence the two-day stall is closed.

## Open decisions

None. The failure message stays role-neutral: both roles already read the same words, and the
documenter's own prompt carries its lane.
