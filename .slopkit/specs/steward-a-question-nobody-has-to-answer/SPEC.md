---
mr_iid: 178
---
# A question nobody has to answer, and a tracker nobody can close

## Problem Statement

Steward review, 2026-11-11. Last night's review (`!168`) merged and shipped two guards, and both
hold: the 02:03 schedule (`17073`) created no sibling `api` pipeline, and the last `no visible reply
within 120s` note on any merge request is `2026-11-10T12:33Z`, before that image deployed.

What is left is the same coin's other side. A human-owned state is written by an agent, the
automation cannot read it back, and each side then acts on a different belief: one waits fifteen
minutes for an answer nobody needs, the other keeps asserting approvals that no longer exist.

Read from `main` = `1aaf485d` on 2026-11-11, against pipeline `17073` (the 02:03 schedule) and the
`main` push pipelines of the previous two days. Jobs are
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

### 1. A planner asks a human to confirm a plan that is already under way, and the gate waits out its budget

`main` is red on its own head as this is written, and the cause is a question about a trailing
newline in a two-file demo project.

- `17060` (push of `1aaf485d`, 16:56) fails `test-integration-main` (`82536`) after **1272 s** with
  `Error: tester resolution on !2 timed out after 900000ms`.
- Inside the child project (`slopkit/dev-agency/test-…`, project `804`) the sequence is complete and
  in order: `status::in-progress` 17:04:16, `status::ready-for-review` 17:04:38, then
  **`human::question` added by `kit-planner` at 17:04:40.390** — two seconds *after* the developer had
  already handed the MR to review.
- The planner's note (`17:04:41`) is a handoff, not a question: it names the plan, the one-line
  execution path and the proof, then ends *"Confirm and I'll move the MR to `status::ready` for the
  developer."* The MR was already past that state, so the promised action could not have meant
  anything even if answered.
- The tester did its job and said so twice: `17:06:05` *"`human::question` is still open from the
  planner … the merge must wait for that answer"*, and `17:06:46` *"Verification at 5091e43 —
  passes … **Held at `status::testing` on purpose**"*. The MR ends the run at
  `human::question,kit::task,status::testing` — never `deploy-approved`, so the suite's step `[11]`
  polls an MR that will never move.
- The relay is not idle in that window: its event log (`82536`, 17:20:27) shows the tester triggered
  at 17:05:56 and a re-dispatch **skipped** at 17:06:44 — *"kit-tester already posted … skipping to
  avoid a loop"*. Correct behaviour, and it leaves the suite with nothing to see.
- [`tests/workflow.integration.ts`](../../../tests/workflow.integration.ts) around `:573`:
  `waitForMrLabels` polls one predicate — "does the MR carry one of `wanted`" — for
  `AGENT_WAIT_MS` (15 min, around `:71`) and dumps relay events only `onTimeout`. Nothing in the loop
  reads `human::question`, so the one state that makes the wait unsatisfiable is the one state it
  never looks at.
- The prompt asks for it:
  [`src/agents/planner.ts`](../../../src/agents/planner.ts) line 24 opens *"Deepen the plan on this
  draft MR and **confirm the execution path with the user**"* and closes with *"Questions go through
  `mr_comment`"*. Whichever the model reads last, the first sentence reads as an instruction to ask.
  A confirmation prompt is a question on the MR with a label that blocks the merge; a comment is not.

Cost, in the last two days of `main` pushes: `16964` (343 s), `16995` (352 s), `17056` (380 s),
`17060` (1272 s) — four red `test-integration-main` runs, 2347 s spent, and the last one red on a
code base that was correct, tested, and verified.

### 2. The stall tracker cannot close when the backlog is closed instead of merged

The tracker issue is now the most-wrong sentence in the project.

- `stalled-merges` (`82638`, 02:03:19) prints `report-stalled-merges: read=0 approved=0 pages=2` and
  then `issue: kept-open #5 (kept open: scanned=0 < last-good 15 - merged 9; treat as read failure,
  not a fix)`.
- The read is not broken. There are **0 open MRs** in `slopkit/agency` right now: the human closed 23
  of them between `2026-11-10T08:46:44Z` and `08:47:20Z` (`!169`, `!158`, `!4`, `!134`, `!113`,
  `!167`, `!118`, `!138`, `!131`, `!135`, `!126`, `!119`, `!106`, `!147`, `!155`, `!165`, `!160`,
  `!154`, `!152`, `!148`, `!132`, `!162`, `!151`), and nine merged. `read=0 pages=2` is two label
  reads, one page each, both correctly empty.
- So the issue still titled *"Approved merge requests with no merge step (3)"* and still listing
  eleven `status::approved` MRs describes approvals that were closed, not merged. Its marker is
  frozen at `at:2026-11-10T02:03:40.594Z`, which is also what freezes the merged-with-status window.
- The arithmetic explains it.
  [`src/integration/stall-issue.ts`](../../../src/integration/stall-issue.ts) around `:291` computes
  `floor = last.scanned - opts.mergedSince` and keeps the tracker open when `scanned < floor`. Only
  merges are counted: `mergedSince` comes from `GitLabClient.countMergeRequestsMergedSince`
  ([`src/gitlab/client.ts`](../../../src/gitlab/client.ts), around `:564`), a `state=merged` read of
  `x-total`. Closures are not a state this report can name, so 15 → 15 − 9 = 6 → `0 < 6` →
  "treat as read failure". Counting the 23 closures gives `15 − 9 − 23 = −17`, and the run would
  close the issue and write the description it is owed.
- The guard's premise is also worth stating plainly: a listing that fails *throws*
  (`listMergeRequestsByLabels` raises on a non-OK response), so it cannot be mistaken for an empty
  one. The shrink it is defending against is closures, which is not a failure at all.

### 3. The nightly steward cannot describe the MR it just opened

- This session's environment: `CI_MERGE_REQUEST_IID=` is empty, as it is in every scheduled run, so
  `ctx.mrIid` is undefined.
- [`src/tools/core/description.ts`](../../../src/tools/core/description.ts) around `:111` reads
  `const mrIid = ctx.mrIid; if (!mrIid) throw new Error("No merge request iid in context")`, and
  `UpdateDescriptionInput` (around `:47`) has no field to pass one. `mr_open_draft` returns the new
  `mrIid` ([`src/tools/core/gitlab-actions.ts`](../../../src/tools/core/gitlab-actions.ts), around
  `:253`) but nothing carries it into the session.
- Yesterday's spec (`!168`) has a planning block only because it was written with a raw
  `PUT /merge_requests/168`; the night before (`!155`) has no `<!-- kit:plan -->` block at all. That
  raw write is the mutation path the tools exist to own. A split run opens several MRs in a row, so
  "seed the session with the last one" is not a fix.

## Solution

A handoff is not a question, and closing work is not a read failure.

A planner finishes by writing the plan and its description block; the MR's status is the handoff,
and no human is asked to bless work that is already in flight. When a question is genuinely open, the
integration suite says so in seconds — naming the role that asked and when — instead of waiting out
fifteen minutes for a merge that its own rules forbid. The stall tracker counts closures alongside
merges, so a backlog that people cleared closes the issue that tracked it, and a nightly steward can
write its own planning block with the tool that owns it.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: four small changes in existing code — three guards that carry a unit test and one prompt
  sentence; one task ships them in one review round, where an epic would only ever have one child.

## User Stories

1. As a person reading `main`'s pipeline, I want a plan that is ready to be handed off without a
   question on the MR, so a trivial change cannot red the default branch.
2. As a maintainer of the integration suite, I want a run that cannot merge to say why in the first
   seconds — naming the role that asked and when — so a red gate is a finding and not a
   quarter-hour of polling.
3. As a person watching stalled merges, I want the tracker to close when the backlog was cleared,
   including by closing MRs, so the issue I read is true.
4. As the steward, I want to write the planning block of the MR I just opened with
   `mr_update_description`, so my own MR needs no unsanctioned write.

## Implementation Decisions

- **The planner's handoff is the plan block, not a question.** The planner instruction stops asking
  for confirmation of a written plan. `mr_ask_human` stays available for a decision that changes the
  plan and that the plan cannot settle; the same instruction already says questions go through
  `mr_comment`, and the two sentences must stop competing.
- **A merge-gating wait refuses to wait on an open question.** The shared label wait used by the
  integration suite gains a blocking-state check on the MR read it already performs: an MR carrying
  `human::question` fails the wait on that poll, naming the label and, from the MR's label events,
  the identity that applied it and when. A label-event read that fails does not swallow the finding:
  the wait still fails on the label alone. The deadline stays for genuine slowness; it is no longer
  the only way out. This is a suite-side guard, so a production run of an agent that asks a human is
  unaffected.
- **Closures are counted, and the tracker's own arithmetic names them.** The merged-since read gains a
  sibling count of MRs closed since the recorded scan (same `x-total` shape, `state=closed`). The
  shrink floor subtracts both. The tracker description records closures next to merges so a later
  reader can see what explains a smaller scan, and so the frozen-marker window is not the only place
  the number can move.
- **`mr_update_description` takes an optional `mrIid`.** It defaults to the session's MR, as today.
  When given, the tool requires that the MR is one this identity opened or may write in this lane —
  authorship by the session's own `kit-*` user, checked from the MR read the tool already does — so an
  explicit iid is not a way around the section-owner rule.

## Testing Decisions

- The label wait: the blocking-question predicate is a pure helper beside the suite's other wait
  helpers ([`src/integration/workflow-wait.ts`](../../../src/integration/workflow-wait.ts), which
  already carries unit tests), so a stub MR carrying `human::question` fails on the first poll with
  the asking identity in the message, and an MR that never carries it still waits as today. The live
  suite calls the same helper on the read it already makes.
- The stall tracker: unit tests beside the current ones, using the recorded-scan marker and a stubbed
  API — merges alone keep the issue open, merges plus closures close it, and a count that cannot be
  read is treated as zero so the guard stays strict.
- The description tool: a session without an MR context succeeds when an iid is passed, still refuses
  an MR the identity did not open, and still refuses a section this role does not own.

## Out of Scope

- The exact-SHA equality in `scripts/wait-relay-ready.sh`, which makes an older pipeline's gate
  unsatisfiable once a newer commit deploys. It is the other half of the 2347 s above
  (`16964`, `16995`, `17056` end in `relay not ready … expected commit …`), it is already planned by
  the `reconcile-identities-and-relay-gate` epic, and it is not re-filed here.
- The planner's habit of promising an action on answer. It is the same prompt failure as the
  confirmation ask and is fixed by the same instruction change; a validator for "will do X on
  answer" is not worth writing.
- `!171`'s missing split, confirmed again tonight: the janitor's `kit::spec` merged on 2026-11-10
  with "epic plus two tasks" in its own SPEC, and no epic plan and no task plan exist for it. That is
  the second lost merge-time split after `!70`, and the unbuilt `durable-split-intents` epic already
  owns the mechanism. Recorded here, not re-filed.
- The cleanup delete leg, red for the fifteenth night (`82637`, 256 archived projects, the same
  `403`). The grant is a human's to make and `!131`'s follow-up owns the message.

## Further Notes

- The smaller fix for the steward's own MR — pass the planning block as `mr_open_draft`'s
  `description` — was not chosen: `mr_update_description` is the path that validates the required
  headings and the section owner, and an MR body written at open would skip both. The tool that owns
  the section should own the write.
- The four `main` reds are a useful shape to remember: two of the three that are not this item's
  subject fail the *freshness* check, and the third fails because the suite waits on a human decision.
  Neither is a broken agent, and both read as broken agents until the trace names the state.
- Sources: GitLab REST API pagination (`x-total` for a count without reading records) and the
  merge-request `state` values (`opened`, `closed`, `locked`, `merged`, `all`) —
  <https://docs.gitlab.com/api/rest/> and <https://docs.gitlab.com/api/merge_requests/>. A human
  pause as a durable suspend-and-resume rather than a bounded poll — LangChain's interrupt contract
  ("saves the graph state … and waits indefinitely until you resume execution") —
  <https://docs.langchain.com/oss/python/langgraph/interrupts>. The approval-as-workflow-state
  framing, and why the pause must not be a prompt instruction a model can skip or over-apply —
  <https://pickaxe.co/post/human-in-the-loop-ai-agents> (secondary; the primary is the interrupt
  contract above).
