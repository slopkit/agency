---
title: The integration suite follows the scaffolder's handoff and the shape it chose
status: "status::draft"
kind: task
parent: steward-a-retype-is-the-task
spec: steward-a-retype-is-the-task
source_mr_iid: 485
split_from_mr_iid: 485
---
# `test-integration-main` follows the scaffolder's handoff and the shape it chose

**Outcome:** a draft spec merge request the scaffolder hands off is followed on the delivery shape its labels then name. A `kit::task` retype runs the task stages on the same merge request; a `kit::epic` retype runs the epic stage on it and then the task merge request the split opens; a merge request still labelled `kit::spec` keeps today's approve, merge and split-child wait. The job log names the shape and the merge request it continues on.
**Spec:** [SPEC.md](../../../specs/steward-a-retype-is-the-task/SPEC.md), item 1.

## Problem and evidence

Three of the five `test-integration-main` failures on `main` on 2026-12-31 (jobs `142440`, `143994`, `144690`) came from one cause. The demo spec the suite writes for itself says "Keep this spec to a single task", the scaffolding skill sizes that as Tiny and requires an in-place `mr_retype` to `kit::task`, and the suite only handles the split path.

The suite approves the spec to `status::ready`, merges it, and then waits 900 seconds for an opened merge request other than the spec merge request that carries `kit::task` or `kit::epic`. A retyped merge request is the spec merge request, so `pickSplitChildMr` in [`src/integration/workflow-wait.ts`](../../../src/integration/workflow-wait.ts) excludes it and nothing ever appears. The three jobs spent 4,698 seconds of CI. In project 1162 the retyped `!1` reached `status::deploy-approved` while the job failed at the merge step with `merge !1 timed out (state=opened)`.

The wait at step `[7]` of [`tests/workflow.integration.ts`](../../../tests/workflow.integration.ts) also ends on the scaffolder's first turn rather than its handoff: `didWork` in [`src/integration/agent-work.ts`](../../../src/integration/agent-work.ts) counts a session with turns as work. In project 1160 the wait printed `no evidence source for agency-1160-1-scaffolder; treating as worked` at 11:36:26, the suite approved at 11:37:29 and merged at 11:39:57, and the scaffolder posted its retype note at 11:41:55, two minutes after the merge request it needed to retype was merged. On the same day the same fixture split three times and retyped three times, so both paths the rules allow have to work.

## In scope

- The wait for the scaffolder on a draft spec ends only on evidence of its handoff: a report note from `bot-scaffolder` (not a start note), or a label change the scaffolder made. A start note alone, a commit alone, or a session with turns leaves the wait running.
- A label-event read that fails while the suite waits is logged and leaves the wait running; the suite neither approves nor merges on that failure.
- The delivery shape is decided from the merge request's labels read after the handoff: `kit::task` means the retyped task merge request, `kit::epic` the retyped epic merge request, `kit::spec` alone the split path. A merge request carrying both `kit::spec` and `kit::task` resolves to the retyped work item, never to a spec merge.
- A retyped `kit::task` merge request runs planner, developer, reviewer, tester and merge on the same merge request, with no spec approve-and-merge step and no split-child wait.
- A retyped `kit::epic` merge request runs the existing epic stage on the same merge request, with no spec approve-and-merge step before it, then finds the task merge request the epic split opened.
- The job log carries one line naming the shape taken and the merge request continued on, distinguishable between a retyped run and a split run.

## Out of scope

- The scaffolder's choice between retype and split, its prompt, and the label or status machine.
- Relay behaviour, dispatch, and the `mr_*` tools.
- The other two `test-integration-main` failures on 2026-12-31: the provider refusal in project 1161 (job `144024`) and the 900-second tester resolution in project 1158 (job `143233`).
- The nightly report retry rule, which is the other task of this epic.
- Faking a split path in a unit test; the live retype proof runs in `test-integration-main` against real agents.

## Risks and unknowns

- **The wait sits between approving a merge request an agent is still working on and stopping at the deadline.** The handoff predicate must end on both allowed paths, and must not end on weaker signals. Check: direct cases show a start note alone, a commit alone and a session with turns leave the wait running; a report note and a label change by `bot-scaffolder` end it; an unreadable label-event read leaves it running. Fallback: if a label-event read cannot distinguish the scaffolder from a human relabel, narrow the predicate to the scaffolder's username rather than widening what ends the wait.
- **The shape decision must read labels after the handoff, never before.** A label read taken before the handoff sees `kit::spec` and takes the spec path, which is how 1160 and 1162 approved and merged a merge request being retyped. Check: the shape decision covers retyped `kit::task`, retyped `kit::epic`, still `kit::spec`, and `kit::spec` plus `kit::task`, and the spec approve-and-merge step is not reached for a retyped merge request. Fallback: re-read the merge request's labels once on entry to each stage rather than caching the first read.
- **On the retyped task path the merge request is its own child.** The split-child lookup must not run at all there. Check: the retyped task path never calls the split-child wait. On the retyped epic path the merge request is merged before the task merge request is looked for, so the open merge request scan returns only what the epic split opened; check that a merged epic does not answer its own child lookup. Fallback: exclude the handoff merge request's iid from the scan explicitly.
- **The epic stage already exists and could have its own spec assumptions.** Check: the retyped epic path reaches the merge without a spec approve-and-merge step. Fallback: report the stage's spec assumption instead of duplicating the epic stage.
- **The unit tests around `didWork` pin the old answer for a session with turns.** The new handoff predicate deliberately changes that answer for the scaffolder wait; other roles' waits keep today's behaviour. Check: the existing cases for roles other than the scaffolder stay green unchanged. Fallback: scope the stricter predicate to the scaffolder wait rather than changing `didWork` for every role.

## Dependencies

None. The two tasks share no code and neither blocks the other.

## Approach

Keep the label-to-outcome rule as a pure function beside the existing split-child rule in `workflow-wait.ts`, so the four shapes are one table in one place and the harness has no scattered `kit::` checks. Put the handoff predicate beside the existing note and commit predicates in `workflow-wait.ts` or `agent-work.ts`, whichever already holds the note-author evidence it needs, and leave `didWork`'s answer for other roles alone. In `tests/workflow.integration.ts`, wait for the handoff at step `[7]`, then read the merge request's labels and branch on the rule; the retyped epic path reuses the orchestrator's existing epic stage. Rejected: treating any activity by the scaffolder as handoff, because that is the 1160 failure; and making the demo spec large enough to force a split, because it hides the path most specs take.

## Acceptance criteria

- Given a draft `kit::spec` merge request the scaffolder retyped in place to `kit::task`, when the scaffolder hands off, then `test-integration-main` takes the task path on the same merge request, skips the spec approve-and-merge step, and carries planner, developer, reviewer, tester and merge through on it.
- Given a draft `kit::spec` merge request the scaffolder retyped in place to `kit::epic`, when the scaffolder hands off, then the suite runs the existing epic stage on the same merge request with no spec approve-and-merge step, then waits for the task merge request the epic split opens.
- Given a draft `kit::spec` merge request that still carries `kit::spec`, when the scaffolder hands off after opening a child merge request, then the suite approves it to `status::ready`, merges it and waits for the child as before.
- Given a merge request carrying both `kit::spec` and `kit::task`, when the suite decides the delivery shape, then it treats it as the retyped task and does not merge a spec.
- Given the scaffolder has posted only a start note, committed, or has a session with a turn, when the suite waits on the draft spec, then the wait continues; when the scaffolder posts a report note or changes a label, the wait ends.
- Given the label-event read fails while the suite waits for the scaffolder, when it polls again, then the failure is logged and the wait continues, and the suite neither approves nor merges on that failure.
- A retyped run and a split run each print one job-log line naming the shape taken and the merge request continued on.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass; the direct cases for the shape table and the handoff predicate sit beside the existing split-child and `didWork` cases and cover retyped `kit::task`, retyped `kit::epic`, still `kit::spec`, `kit::spec` plus `kit::task`, start note alone, commit alone, session with turns, report note, scaffolder label change and an unreadable label-event read.
- The live proof is a green `test-integration-main` job that takes the retype path from scaffolder handoff through merge, whose log line names the shape and the merge request. A faked split would only test the fake.

## Open decisions

None.
