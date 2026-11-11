---
title: A handoff is the plan block, and a closed backlog closes its tracker
status: "status::draft"
kind: task
spec: steward-a-question-nobody-has-to-answer
source_mr_iid: 178
split_from_mr_iid: 178
mr_iid: 180
---
# A handoff is the plan block, and a cleared backlog closes its tracker

**Outcome:** a planner ends a written plan by writing the MR's planning block and letting the status carry the handoff, never by asking a person to confirm it. A merge-gating wait that reads `human::question` on the MR stops on that poll and says who asked and when. The nightly stall tracker counts closed MRs beside merged ones, so a backlog people cleared closes the issue that tracked it, and its description states both numbers. A session with no MR context writes a named MR's planning block with `mr_update_description`.

**Spec:** `.slopkit/specs/steward-a-question-nobody-has-to-answer/SPEC.md`, items 1–4. Delivery shape: medium, single task — no epic, no milestone.

## Problem and evidence

Three findings from `main` on 2026-11-11, each with the run that shows it.

- `17060` (`test-integration-main` job `82536`) fails after 1272s with `tester resolution on !2 timed out ��after 900000ms`. Inside the child project the sequence is complete: `status::ready-for-review` at 17:04:38, `human::question` applied by `kit-planner` at 17:04:40, and the planner's own note is a handoff ending *"Confirm and I'll move the MR to `status::ready` for the developer"* — a state the MR had already left. The suite's `waitForMrLabels` polls one predicate, "does the MR carry a wanted label", and never reads the one label that makes its answer impossible.
- The confirmation ask is carried by two mounted instructions: the planner's role sentence in `src/agents/planner.ts` opens *"confirm the execution path with the user"*, and `src/skills/planning/SKILL.md` step 6 tells the planner to `mr_ask_human` unless the MR is `kit::protector`. The same prompt also says questions go through `mr_comment`, so the two sentences compete for the same decision.
- `stalled-merges` job `82638` prints `read=0 approved=0 pages=2` and keeps issue #5 open with `scanned=0 < last-good 15 - merged 9`. The read is healthy: a person closed 23 MRs on 2026-11-10 between 08:46:44Z and 08:47:20Z and nine merged. The shrink floor in `src/integration/stall-issue.ts` subtracts merges only, because the only count it has comes from a `state=merged` read; closures are not a state that report can name, so a cleared backlog is indistinguishable from a failed read.
- A scheduled steward run has no `CI_MERGE_REQUEST_IID`, so `mr_update_description` stops at "No merge request iid in context" even though `mr_open_draft` just returned one; `!168` needed a raw `PUT /merge_requests/168` to get a planning block and `!155` has none.

## In scope

1. **The planner's handoff is the plan block and the status.** No instruction mounted on the planner asks a person to confirm a written plan, or promises an action on their answer. `mr_ask_human` remains for a decision that changes the plan and that the plan cannot settle; ordinary questions stay on `mr_comment`. A planner woken on an MR a later lane already advanced does not move the status backwards.
2. **A merge-gating wait refuses an open question.** The shared label wait the integration suite uses for a merge verdict reads `human::question` from the MR read it already makes. When the label is present the wait ends on that poll, naming the label, the identity that applied it, and when — read from the MR's label events. If the label events cannot be read, the wait still ends on the label alone. An MR that never carries the label waits as it does today, to the same deadline.
3. **Closures are counted beside merges.** The nightly stall report asks GitLab for the number of MRs closed since the recorded scan, as it already asks for merged ones, and the shrink floor subtracts both. The tracker description states both counts, so a smaller scan is explained where a reader sees it. A count that cannot be read stays 0, which keeps the guard strict.
4. **`mr_update_description` takes an optional `mrIid`.** Absent, it behaves as today, on the session's MR. Given, it writes that MR after checking the session's own `kit-*` identity opened it, and keeps the existing section-owner rule, so an explicit iid is not a way around it.

## Out of scope

- `scripts/wait-relay-ready.sh`'s exact-SHA comparison; the `reconcile-identities-and-relay-gate` epic owns it.
- Validating "I will do X on answer" phrasing; the instruction change removes the promise instead.
- Relay dispatch, preflight, and round-budget behaviour: a production agent that genuinely asks a human keeps working exactly as now.
- `!171`'s lost split and the `durable-split-intents` mechanism.
- The cleanup delete leg's `403`.
- The suite's timeouts, poll interval, and which stages it gates.

## Risks and unknowns

- **Authorship versus lanes.** An explicit iid must not let one role write another role's MR, and the guardian's own `kit::spec` MR must keep working — the guardian is that MR's author, so the check holds. Check: a call naming an MR from another identity is refused and the error names the author. Fallback: refuse with the author and the expected identity, never silently fall back to the session MR.
- **Failing a wait a suite case deliberately keeps open.** The suite is the gate, not a production path; a case that asks a human on purpose must not be waiting for a merge verdict. Check: the existing question-asking coverage still passes. Fallback: apply the check only to the merge-verdict waits.
- **An extra request per poll.** Read label events only when the question label is present, not on every poll, or every gated stage gains a request per second.
- **`state=closed` accounting.** GitLab's states are `opened`, `closed`, `locked`, `merged`, `all` (with `merged` commonly reported as closed-with-merge), so the two counts must not double-count a merge. Check: a stubbed client case where one merge and one closure are each counted once. Fallback: derive closures from a single `state=all` read minus the other two, or drop the count back to merges and keep the tracker open (the strict direction).
- **A status already advanced.** A planner woken on an MR a developer claimed must leave the status alone; the promise "I'll move it to ready" was reachable only because the planner assumed it was still draft. Check: a planner run on an MR at `status::ready-for-review` changes nothing. Fallback: the status machine's own transitions decide.

## Dependencies

None. The four changes touch separate surfaces and fit one review round. The description change is self-hosting: this split is the first session that would use it.

## Approach

- The planner instruction exists in two mounted surfaces — the role sentence and the planning skill's step 6 (plus the skill's `description` line used for selection). Change their meaning together, so the skill body and the role prompt cannot disagree again. Rejected: only editing the role sentence, which is why the ask survived the last revision.
- The wait guard belongs beside the suite's other pure wait predicates, which already carry unit tests, so the verdict is provable without GitLab: one predicate takes the labels plus the label events and answers with the finding text; the suite's wait calls it on the read it already makes and throws a non-transient error so the poll stops instead of retrying.
- The stall count is a sibling of the merged count on the GitLab client, same `x-total` shape with `state=closed`. The issue module stays I/O-free and gains `closedSince` beside `mergedSince`, subtracted from the same floor and printed in the description's read line; the script owns the clock and the read.
- The description tool carries an optional iid from its input into the core call, resolves it against the session MR, and reads the MR once for both the section-owner check and the author check. Rejected: writing the planning block at `mr_open_draft` time — that path skips the heading and owner validation the tool exists to enforce.

## Acceptance criteria

- A planner that finishes a task plan writes the planning block and leaves no `human::question` of its own; a person reading the MR sees the plan, not a request to confirm it.
- A planner that needs a decision the plan cannot settle still reaches the human through `human::question`.
- A merge-gating wait whose MR carries `human::question` ends on the first poll that reads the label, and its message names the label, the username that applied it, and the timestamp.
- If the label events cannot be read, the same wait still ends on the label, and its message names no asker.
- An MR that never carries the label still waits to its deadline and resolves on the wanted label as today.
- The stall report closes its tracker when the opened listing shrank by merges plus closures since the recorded scan, and the issue it closes states both counts.
- A shrink explained by merges alone keeps the tracker open, and so does a closed count that could not be read.
- A session with no MR context writes the planning block of an MR it names, and that MR's description comes back updated.
- The same tool refuses an iid whose MR was not opened by this role's identity, and refuses a section this role does not own; called without an iid it still targets the session's MR.

## Proof

- `npm test` — the wait-predicate cases (question present, question absent, events unreadable), the stall cases (merges only keeps open, merges plus closures closes, unreadable closes nothing), the client count cases, and the description cases (explicit iid updates the named MR, another identity's MR refused, wrong section refused).
- `npm run check:types` and lint over the touched code.
- The next `stalled-merges` schedule prints a closed count and closes #5, whose backlog was cleared, instead of keeping it open.
- The next `main` push's `test-integration-main` either passes or fails in seconds naming the state it found, never after 900s of polling an unsatisfiable wait.
- The next nightly steward MR carries a `<!-- kit:plan -->` block written with `mr_update_description`, with no raw description write.

## Open decisions

- None. The spec fixes the authorship rule as an identity check and the wait as a suite-side guard.
