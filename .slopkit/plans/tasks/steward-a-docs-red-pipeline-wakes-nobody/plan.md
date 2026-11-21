---
title: A docs merge request whose red pipeline wakes nobody
status: "status::draft"
kind: task
mr_iid: 244
---

# A docs merge request's red pipeline wakes the role that owns its merge

**Outcome:** a `kit::docs` merge request whose pipeline fails wakes the documenter when the merge
gate would have accepted that documenter, so a promised merge stops waiting on a person noticing two
days later.

**Spec:** none. This was opened as a `kit::spec` and ran at spec size; the MR is now the task that
implements it (see the note on this MR).

## Problem and evidence

`agency!239` is a `kit::docs` merge request that fixes one page and one relay table row. The reviewer
approved it at `2026-11-19T06:36:38Z`; the documenter answered four seconds later that it would merge
once the pipeline was green, then pushed the follow-up commit at `06:52:54Z`. Pipeline `18093` failed
at `test-integration` after 930 s — not the docs: the job was waiting on a `kit-developer` in a
throwaway `dev-agency` project and lost two of its 34 checks on a session that did not answer.

Forty-three hours later that MR still sits at `status::approved`, `detailed_merge_status: mergeable`,
with a failed head pipeline, and no agent has touched it. GitLab blocks the merge for as long as the
pipeline is red, "regardless of the project setting"
([merge checks](https://docs.gitlab.com/user/project/merge_requests/auto_merge/)), so on a docs MR
the pipeline outcome decides whether the documenter can merge at all.

`src/relay/pipeline-wake.ts` knows the green outcome and returns early on the red one: the `failed`
branch answers `{ wake: false, reason: "docs_mr" }` before the merge-owner question is asked. The
relay receives the event either way — pipeline webhooks fire when a pipeline's status changes — so
the loss is in the decision, not in delivery.

The cost is not one MR. Of eleven `kit::docs` MRs at `status::approved` across the group that night,
six carried a merge-blocking latest pipeline and none could be woken: `agency!239` (`18093` failed),
`rig-analytics!13` (`18086`), `push!7` (`18052`), `cram!41` (`17828`), `skills!3` (`16862`), and
`rig!90`/`rig!89` (`skipped`).

## In scope

- A failed pipeline on an open `kit::docs` MR that the documenter owns — `status::approved` without
  `kit::preview`, or `status::deploy-approved` — wakes the documenter with the existing failure
  wake.
- The green outcome and the red outcome read the same answer to "who owns this merge", so a later
  change to which docs states are mergeable moves both together.
- The failure wake keeps its current cap: after three consecutive failures the role is told once to
  ask a person, and that MR stays quiet until a success or a cap forget.
- A docs MR at `status::ready-for-review`, `status::changes-requested`, or no status still wakes
  nobody on a red pipeline.
- Code MRs keep every wake they have today.

## Out of scope

- The four approved docs MRs whose CI is green or absent and which nobody merged (`skills!6`,
  `ui!14`, `ui!15`, `chat-stack!2`). Their cause is not this rule.
- Red `schedule` and `push` pipelines on the default branch, including the nightly lost on
  2026-11-20. That is `!236`'s subject.
- Retrying a flaky job, or deciding whether a red docs pipeline is retried, fixed, or raised.
- The nightly lane wording (`!241`) and the in-memory failure cap that forgets on restart.

## Risks and unknowns

- Extending the failure outcome to a second role could quietly change the cap. The check is a docs MR
  with three leading failures and a code MR with the same input: each yields one cap wake, then
  silence with the cap already notified.
- The documenter may not be able to fix the failure (another project's integration test, as in
  `!239`). The existing prompt already ends in "if the failure is not yours to fix, call
  `mr_ask_human`"; the check is that the message a docs wake carries is the same one a code wake
  carries.

## Dependencies

None. The rule module and its decision table are on `main` and no other open work touches them.

## Approach

Give the failed branch the same merge-owner predicate the success branch already uses, and let that
predicate name the role. Rejected: a fourth decision reason, which would duplicate the cap handling
and the notification key, and a docs branch in the event handler, which would move the decision out
of the pure rules that the decision table tests.

## Acceptance criteria

- A failed pipeline on an open docs MR labelled `kit::docs` and `status::approved`, with no
  `kit::preview`, wakes the documenter.
- The same input at `status::deploy-approved` wakes the documenter.
- The same input with `kit::preview` at `status::approved` wakes nobody, because deploy approval owns
  it.
- The same input at `status::ready-for-review` or `status::changes-requested` wakes nobody.
- A failed pipeline on a code MR wakes the developer at every implementing status, as it does today.
- With three leading failures, a docs MR wakes the documenter once with the ask-a-person message and
  is not woken again while the cap is already notified.
- A docs MR that is merged or closed wakes nobody.
- The wake's message names the MR and keeps the fix-push-wait instruction with the ask-a-human
  fallback.

## Proof

- The rule's decision table gains the docs rows; the run reports them passing beside the unchanged
  code-MR rows, and a type check passes over the widened role on the failure outcome.
- A failed pipeline on a real docs MR after this lands logs
  `relay: pipeline project=… mr=!… status=failed wake=true reason=ci_failed` and the documenter posts
  a note on that MR.

## Open decisions

- Whether the failure message should mention that the MR is a docs MR. The current words are
  role-neutral and already tell the reader to ask a person when the failure is not theirs; only raise
  this if the documenter's first response to `!239`-style failures shows it needs the hint.
