---
mr_iid: 244
---
# A docs merge request whose pipeline goes red wakes nobody

Steward review, 2026-11-21 (pipeline `18220`, scheduled 02:03, sha `2c9af3c`). The night came back
green where the report runs: `stalled-merges` in 17.5 s with
`read=1 approved=1 pages=2 merged-since=2 closed-since=1 lanes=5 lane-findings=2 lane-unjudged=0`,
two merges landed since the last scan, and `cleanup-projects` found 0 of 8 to archive and 0 of 84 to
delete. What it named is the subject here.

## Problem Statement

### The documenter promised a merge and nothing told it the pipeline broke

`!239` is a `kit::docs` merge request that fixes one page and one relay table row. The reviewer
approved it at `2026-11-19T06:36:38Z`. The documenter answered four seconds later that it would
merge once the pipeline was green:

> Merging !239 once its pipeline is green. A `kit::docs` MR at `status::approved` with no preview
> label.

It then pushed the reviewer's follow-up commit at `06:52:54Z`. That push started pipeline `18093`,
which failed at `test-integration` after 930 s. The failure is not the docs: the job was waiting on a
`kit-developer` in a throwaway `dev-agency` project and lost two of its 34 checks on a session that
did not answer. Forty-three hours later the merge request still sits at `status::approved` with
`detailed_merge_status: mergeable` and a failed head pipeline, and no agent has touched it. Tonight's
report is the only thing that has said its name since:

```text
stalled !239 status::approved pipeline 43h
lane !239 status::approved documenter 43h
```

GitLab blocks that merge for as long as the pipeline is red. The merge checks list says a CI/CD
pipeline must complete successfully before a merge request merges, "regardless of the project
setting" ([GitLab, auto-merge and merge
checks](https://docs.gitlab.com/user/project/merge_requests/auto_merge/)). So on a docs MR the
pipeline outcome decides whether the documenter can merge at all.

### The wake rule knows the green outcome and returns early on the red one

The relay's pipeline rules carry one sentence of intent: a green pipeline on a docs MR that the
documenter may merge wakes the documenter, because it "owns `kit::docs` MRs and is the only role the
merge gate accepts for them". The failure branch above it returns before the kind is ever weighed:

```ts
if (input.pipelineStatus === "failed") {
  if (kind === "docs") return { wake: false, reason: "docs_mr" };
```

That line says a docs MR's red pipeline is noise. It is the opposite of noise: it is the one event
that stops the merge the same rule just woke the documenter to perform. The relay receives the event
either way, since pipeline webhooks fire "when the status of a pipeline changes" ([GitLab, webhook
events](https://docs.gitlab.com/user/project/integrations/webhook_events/)); the loss is in the
decision, not in delivery.

The cost is not one merge request. Of the eleven `kit::docs` merge requests open across the group at
`status::approved` tonight, six carry a merge-blocking latest pipeline and none of them can be woken:

| MR | latest pipeline | merge-blocking |
|----|-----------------|----------------|
| `agency!239` | `18093` failed | yes |
| `rig-analytics!13` | `18086` failed | yes |
| `push!7` | `18052` failed | yes |
| `cram!41` | `17828` failed | yes |
| `skills!3` | `16862` failed | yes |
| `rig!90`, `rig!89` | `skipped` | yes |

Four more sit approved with a green pipeline or none (`skills!6`, `ui!14`, `ui!15`, `chat-stack!2`).
Those are a different question and stay out of this one.

### Nothing else carries the red outcome for a docs MR

The nightly report names the merge request and cannot move it: it writes only to its ledger issue. A
person reading it cannot tell this stall from an abandoned one, because both look like an MR with no
note since the day it was approved. The lane check agrees the documenter is the late role, and the
wake rule it would need is the one that declined to fire.

## Solution

A docs merge request whose pipeline goes red wakes the role that owns its merge, with the same
failure wake every code merge request already gets: fix it, push, and wait, or ask a person when the
failure is not the merge request's own. The role that would have merged on green is the role told
about red. A stranded docs merge request stops being a fact only the nightly report knows.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one decision in the relay's pure pipeline-wake rules plus its test table.

## User Stories

1. As the documenter who wrote a docs merge request, I want to be woken when its pipeline goes red,
   so the merge I said I would do does not wait on a person noticing two days later.
2. As whoever reads the nightly stall report, I want a docs merge request stuck on red CI to have a
   live owner, so the report's `pipeline` line describes a lane that is working rather than one that
   died mid-sentence.
3. As an operator, I want each merge-blocking pipeline outcome delivered to the role that can act on
   it, so no merge request waits on an event no wake covers.

## Implementation Decisions

- The documenter is the merge owner of a `kit::docs` merge request that is `status::approved` without
  `kit::preview`, and of one at `status::deploy-approved`. Those are the two states the green wake
  already recognises. A failed pipeline in either state wakes the documenter instead of returning
  `docs_mr`.
- The green and red outcomes read one predicate, so the role named for green is the role named for
  red. Any later change to which docs states are mergeable moves both outcomes together.
- The wake reuses the existing failure outcome rather than adding a fourth. The three-consecutive-
  failures cap, its per-merge-request notification key, and the prompt that tells the role to stop
  and ask a person all apply to docs unchanged. A permanently red docs pipeline asks a person after
  three attempts instead of waking a role forever.
- The failure prompt already covers this case. It says to fix, push and wait for the next result, and
  to ask a person when the failure is not yours to fix. A docs pipeline that fails on another
  project's integration test is the second case, and the existing words carry it.
- A docs merge request at `status::ready-for-review` or `status::changes-requested` keeps today's
  answer. Those states belong to the review cycle, and a reviewer or documenter is already being
  woken by the label that put it there.
- The decision stays pure and free of GitLab reads. Nothing about this change needs a new API call.

## Testing Decisions

The rule module already has a decision table beside it, and every case in this change is a row in
that table: pipeline status, labels, merge-request state, consecutive failures. Add the docs
combinations to it rather than starting a second file.

The regression that matters is the night this was found: the labels on `!239` at the moment its
pipeline failed, against a failed status, must decide `wake: true, role: "documenter", reason:
"ci_failed"`. Its neighbours are the cases that must not change: a non-docs merge request at
`approved` still wakes the developer, a docs merge request with `kit::preview` still leaves the
decision to deploy approval, and a docs merge request at `ready-for-review` still wakes nobody.

## Out of Scope

- The four approved docs merge requests whose CI is green or absent and which nobody merged
  (`skills!6`, `ui!14`, `ui!15`, `chat-stack!2`). Their cause is not this rule and needs its own
  evidence.
- A red `schedule` or `push` pipeline on the default branch, and the nightly pipeline that was lost
  on 2026-11-20 with four jobs killed at the runner's stuck timeout. That is `!236`'s subject, and
  tonight is more evidence for it, not a second spec.
- Retrying a flaky job automatically. Whether a red docs pipeline is retried, fixed or raised with a
  person stays the documenter's judgement.
- The wording of the nightly lane line, which says a role "never ran" for a merge request where the
  role posted a start note and then went quiet (`!241`). The finding is right; the words are not.
- The relay's in-memory failure-cap set, which forgets every cap on restart. It is a separate
  defect with no observed cost yet.

## Further Notes

Research read for this spec, with the quotes and URLs, is in
[`RESEARCH.md`](RESEARCH.md): Kubernetes design principles on level-based control, GitLab's merge
checks and pipeline webhook events, and Temporal's resumable-activity pattern for a parked step that
needs an addressed signal.

The pattern is the one this review keeps meeting in different clothes: the system is edge-triggered,
so every merge-blocking transition has to have an edge. Level-based control would cover a missed
edge by re-reading who owes the next move, and the nightly lane report is the closest thing the
project has to that reader. It reports; it cannot wake.
