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

**Outcome:** a planner ends a written plan by writing the MR's planning block and letting the status carry the handoff, never by asking a person to confirm it. A merge-gating wait that reads `human::question` on the MR stops on that poll, records the finding in the run's results, and says who applied the label and when. The nightly stall tracker counts closed MRs beside merged ones, so a backlog people cleared closes the issue that tracked it, and its description states both numbers. A session with no MR context writes a named MR's planning block with `mr_update_description`.

**Spec:** `.slopkit/specs/steward-a-question-nobody-has-to-answer/SPEC.md`, items 1–4. Delivery shape: medium, single task — no epic, no milestone.

## Problem and evidence

Three findings from `main` on 2026-11-11, each with the run that shows it.

- `17060` (`test-integration-main` job `82536`) fails after 1272s with `tester resolution on !2 timed out after 900000ms`. Inside the child project the sequence is complete: `status::ready-for-review` at 17:04:38, `human::question` applied by `kit-planner` at 17:04:40, and the planner's own note is a handoff ending *"Confirm and I'll move the MR to `status::ready` for the developer"* — a state the MR had already left. The suite's `waitForMrLabels` polls one predicate, "does the MR carry a wanted label", and never reads the one label that makes its answer impossible.
- The confirmation ask is carried by two mounted instructions that disagree with a third: the planner's role sentence opens *"confirm the execution path with the user"*, the planning skill's step 6 tells the planner to `mr_ask_human` unless the MR is `kit::protector`, and the same prompt also says questions go through `mr_comment`. Three sentences compete for one decision, and the ask has already survived one revision.
- `stalled-merges` job `82638` prints `read=0 approved=0 pages=2` and keeps issue #5 open with `scanned=0 < last-good 15 - merged 9`. The read is healthy: a person closed 23 MRs on 2026-11-10 between 08:46:44Z and 08:47:20Z and nine merged. The shrink floor in `src/integration/stall-issue.ts` subtracts merges only, because the only count it has comes from a `state=merged` read; closures are not a state that report can name, so a cleared backlog is indistinguishable from a failed read.
- A scheduled steward run has no `CI_MERGE_REQUEST_IID`, so `mr_update_description` stops at "No merge request iid in context" even though `mr_open_draft` just returned one; `!168` needed a raw `PUT /merge_requests/168` to get a planning block and `!155` has none.

One fact shapes the wait fix and is not in the spec: the shared poll helper behind every gated stage catches each throw and keeps polling. `isTransient` only decides whether the elapsed time counts against the deadline, so "throw a non-transient error" ends the wait at the deadline with a better message, not on the poll that saw the question. Stopping in seconds needs the helper to honour a finding as fatal, or the predicate path to end the poll itself.

## In scope

1. **The planner's handoff is the plan block and the status.** No instruction mounted on the planner asks a person to confirm a written plan, or promises an action on their answer. `mr_ask_human` remains for a decision that changes the plan and that the plan cannot settle; ordinary questions stay on `mr_comment`. A planner woken on an MR a later lane already advanced does not move the status backwards.
2. **A merge-gating wait refuses an open question.** The shared label wait the integration suite uses for a merge verdict reads `human::question` from the MR read it already makes. When the label is present the wait ends on that poll, naming the label, the identity that applied it, and when — read from the MR's label events, fetched only when the label is present. If the label events cannot be read, the wait still ends on the label and names no asker. The finding is recorded as a named failing check, so the run still prints its summary and still dumps relay events; a wait that finds nothing waits to the same deadline as today.
3. **Closures are counted beside merges.** The nightly stall report asks GitLab for the number of MRs closed since the recorded scan, as it already asks for merged ones, and the shrink floor subtracts both. The tracker description states both counts, so a smaller scan is explained where a reader sees it. A count that cannot be read stays 0, which keeps the guard strict.
4. **`mr_update_description` takes an optional `mrIid`.** Absent, it behaves as today, on the session's MR. Given, it writes that MR after checking the session's own `kit-*` identity opened it, and keeps the existing section-owner rule, so an explicit iid is not a way around it. The field is offered by every surface that declares this tool, not only the one the steward happens to use.

## Out of scope

- `scripts/wait-relay-ready.sh`'s exact-SHA comparison; the `reconcile-identities-and-relay-gate` epic owns it.
- Validating "I will do X on answer" phrasing; the instruction change removes the promise instead.
- Relay dispatch, preflight, and round-budget behaviour: a production agent that genuinely asks a human keeps working exactly as now.
- `!171`'s lost split and the `durable-split-intents` mechanism.
- The cleanup delete leg's `403`.
- The suite's timeouts, poll interval, and which stages it gates.

## Risks and unknowns

- **A throw is not an exit.** Every gated stage runs on a helper that retries whatever the predicate throws, so a guard written as a throw still burns the deadline. Check: a case with a stubbed clock and sleep where the blocking finding ends the poll on the first read, with no sleep taken and no deadline consumed. Fallback: a fatal-finding signal the helper honours, keeping the throw path untouched for transient errors.
- **A finding that loses the evidence around it.** An error leaving the wait unwinds the whole run, so the summary and the relay dump never print — the one diagnostic that says who asked. Check: a failing case still prints `INTEGRATION RESULTS` and the relay events. Fallback: record the finding as a failed check and continue to the report.
- **Authorship versus lanes.** An explicit iid must not let one role write another role's MR, and the guardian's own `kit::spec` MR must keep working — the guardian is that MR's author. The author comparison must use the identity username the session's token actually belongs to, taken from the same table that mints the token, not a second `kit-<role>` template that a persona change would silently break. Check: a call naming an MR from another identity is refused and the error names the author; the guardian's own MR case passes. Fallback: refuse with the author and the expected identity, never silently fall back to the session MR.
- **Two declared tool surfaces, no parity check.** The description tool's input is declared twice — the Flue tool and the operator's OpenCode adapter — and nothing fails when they drift, so the iid could land on one and silently vanish on the other. Check: a case per surface accepting the field. Fallback: assert in a test that both declarations list the same args.
- **Reading an older description.** The tracker's read line gains a count, and the issue it must close tonight was written before the change (`at:2026-11-10T02:03:40.594Z`, no closed count). Check: a fixture of the live body still parses to the same recorded scan. Fallback: treat a missing count as 0, the strict direction.
- **`state=closed` accounting.** GitLab's states are `opened`, `closed`, `locked`, `merged`, `all`, and whether `closed` also returns merged MRs decides the arithmetic. Over-counting closures is the unsafe direction: it closes a tracker on a read that failed. Check: a stubbed client case where one merge and one closure are each counted once, and one where the closed count comes back as the merged count. Fallback: derive closures from a single `state=all` read minus opened minus merged, or drop back to merges and keep the tracker open.
- **An extra request per poll.** Read label events only when the question label is present, not on every poll, or every gated stage gains a request per second.
- **A status already advanced.** A planner woken on an MR a developer claimed must leave the status alone; the promise "I'll move it to ready" was reachable only because the planner assumed it was still draft. Check: a planner run on an MR at `status::ready-for-review` changes nothing. Fallback: the status machine's own transitions decide.
- **Failing a wait a suite case deliberately keeps open.** The suite is the gate, not a production path; a case that asks a human on purpose must not be waiting for a merge verdict. Check: the existing question-asking coverage still passes. Fallback: apply the check only to the merge-verdict waits.

## Dependencies

- The planning skill is Agency-owned and mirrors byte-for-byte into the operator layer for archive reasons; a drift test fails the suite. The instruction change touches both copies in one commit, and the layer's sync script is the safe way to regenerate the mirror.
- None outside this repository. The four changes touch separate surfaces and fit one review round. The description change is self-hosting: this split is the first session that would use it.

## Approach

- The planner instruction is split three ways — the role sentence, the skill body, and the skill's one-line selection description. Change their meaning together, because that spread is why the ask survived the last revision. Rejected: only editing the role sentence.
- The wait guard belongs beside the suite's other pure wait predicates, which already carry unit tests, so the verdict is provable without GitLab: one predicate takes the labels plus the label events and answers with the finding text; the suite's wait calls it on the read it already makes. The poll helper learns one thing: a finding it must not retry. Rejected: a second bespoke loop in the suite, which is how the timeout became the only exit.
- The stall count is a sibling of the merged count on the GitLab client, same `x-total` shape. The issue module stays I/O-free and gains `closedSince` beside `mergedSince`, subtracted from the same floor and printed in the description's read line; the script owns the clock and the read, as it does for merges today.
- The description tool carries an optional iid from its input into the core call, reads the named MR once for both the section-owner check and the author check, and leaves the no-iid path on the session MR untouched. Rejected: writing the planning block at `mr_open_draft` time — that path skips the heading and owner validation the tool exists to enforce.

## Acceptance criteria

- A planner that finishes a task plan writes the planning block and leaves no `human::question` of its own; a person reading the MR sees the plan, not a request to confirm it.
- A planner that needs a decision the plan cannot settle still reaches the human through `human::question`.
- A planner woken on an MR that a later lane already advanced leaves the status where it is.
- A merge-gating wait whose MR carries `human::question` ends on the first poll that reads the label, and its message names the label, the username that applied it, and the timestamp.
- That failed wait still prints the run's results summary and the relay events around it.
- If the label events cannot be read, the same wait still ends on the label, and its message names no asker.
- An MR that never carries the label still waits to its deadline and resolves on the wanted label as today.
- The stall report closes its tracker when the opened listing shrank by merges plus closures since the recorded scan, and the issue it closes states both counts.
- A shrink explained by merges alone keeps the tracker open, and so does a closed count that could not be read.
- A tracker description written before this change is still read as the scan it recorded.
- A session with no MR context writes the planning block of an MR it names, and that MR's description comes back updated.
- Every surface that offers the description tool accepts the optional iid.
- The same tool refuses an iid whose MR was not opened by this role's identity, and refuses a section this role does not own; called without an iid it still targets the session's MR.

## Proof

- `npm test` — the wait-predicate cases (question present, question absent, events unreadable) and the poll case proving the finding ends the wait on the first read without spending the deadline; the stall cases (merges only keeps open, merges plus closures closes, unreadable closes nothing, an older description still parses); the client count cases (one merge and one closure counted once each); the description cases (explicit iid updates the named MR, another identity's MR refused, wrong section refused, no iid still targets the session MR); the surface-parity case; the layer mirror test staying green after the instruction change.
- `npm run check:types` and lint over the touched code.
- The next `test-integration-main` on `main` either passes or fails in seconds with a named failing check that names the label, the asker, and the time, and the run's summary above it.
- The next `stalled-merges` schedule prints a closed count and closes #5, whose backlog was cleared, instead of keeping it open.
- The next nightly steward MR carries a `<!-- kit:plan -->` block written with `mr_update_description`, with no raw description write.

## Open decisions

- None. The spec fixes the authorship rule as an identity check and the wait as a suite-side guard.
