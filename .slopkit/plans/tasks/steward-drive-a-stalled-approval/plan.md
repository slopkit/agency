---
title: A stalled approval is driven once, with the refusal that holds it
status: "status::draft"
kind: task
spec: steward-the-stall-nobody-drives
source_mr_iid: 269
split_from_mr_iid: 269
mr_iid: 270
---
# A stalled approval is driven once, with the refusal that holds it

**Outcome:** the nightly report drives a stalled approved merge request once to the role its labels name, records that attempt in the stall issue, and names it for a person on the next night on the same clock. The reason printed and the wake sentence both name the refusal the merge endpoint would give first, so a conflict is no longer hidden behind a failed pipeline.
**Spec:** `.slopkit/specs/steward-the-stall-nobody-drives/SPEC.md`.

## Problem and evidence

`!246` has sat at `kit::docs` and `status::approved` since 2026-11-22. The report named it on seven consecutive nights, and tonight's trace still reads `redrive: driven=0 skipped=0 escalated=0 deferred=0 refused=0 already=0`; the issue's marker is `<!-- attempts: -->`. The drive is handed the lane findings alone, so an approval never becomes a key: [`stall-redrive.ts`](../../../src/integration/stall-redrive.ts) keys on the merge request, the role, the status label and its newest `add`, and the caller passes `laneReport.findings`.

The lane question sees `!246` and clears it, because the documenter wrote after the approval clock. Only the approval question knows the merge is stuck, and that question's findings never reach the drive. One list is missing from the one decision.

The line also names the wrong blocker. `!246` reports `detailed_merge_status: "conflict"` and a failed head pipeline, and `stalledReason` asks about the failed pipeline before it consults `detailed_merge_status` for a conflict, so the issue says `pipeline`. A reader who repairs CI still meets the conflict.

The wake a person had to ask for is on the record: the documenter merged `main` on 2026-11-23 and stopped. The nightly prompt would tell it that no note from `@kit-documenter` has appeared since, which is false for that merge request.

## In scope

- An approved merge request the report already calls stalled, with a role its labels name and a readable approval clock, becomes a finding for the nightly decision. Its key is the merge request, the role, the approval status label and that label's newest `add`.
- One finding shape for both questions. A stall carries the approval label, the role the relay's own label rule picks, that label's newest `add` as its clock, and its age; the lane finding already has that shape.
- The decision takes one list: both questions' findings merged, deduplicated by key before the cap, and ordered by age, oldest waiting period first, with a deterministic tie-break. That one list feeds the plan and the ledger.
- The decision sends at most one wake per key to that role, under the existing cap, ledger and one-per-night rules. A skip or a refusal still burns no attempt.
- The ledger holds every finding the night considered, so an accepted stall attempt is still there the next night and becomes an escalation that says the merge request needs a person, instead of a second wake.
- A stalled merge request whose labels name no role, whose approval clock the label history cannot supply, which is a draft, or which carries `human::question` or `status::blocked`, is still named in the issue but is not offered to the drive.
- The printed reason is `conflict` whenever either conflict signal says so, even beside a failed pipeline. `pipeline` stays the reason when no conflict signal is present and the head pipeline failed. Every other ranking is unchanged, the reason stays one of the four words, and the ranking lives in one function the report and the relay both call.
- A stall wake names the approval label, the clock, the stopped merge step and, when the relay's own read yields one, the refusal word. A lane wake keeps today's sentence that no note from the role appeared since the clock. Neither wake carries the other's sentence.
- The night writes what it writes today: the issue, and one request per driven key. No label, no merge request comment, no merge, no undraft, no `human::question`.

## Out of scope

- `!246` itself. The first night after this lands drives it; what the documenter does with the wake is its own lane.
- The daily dispatch watch for a session that answers and does nothing (open spec `!267`), and the missing guardian pages for 2026-11-25 and 2026-11-27.
- Driving a key a second time, or on a schedule shorter than one waiting period.
- The preflight's re-run sentence ("nothing moved since — no human change, no peer handoff"). It is true of a stall as well, so it stays as written.
- Any other change to the relay's re-drive route or its guards: same token gate, same live-state re-checks, same one wake per request, same refusal of any field beyond project, merge request and role.
- Re-driving a merge request a person holds or a draft, beyond not driving them.
- The issue's line format and the four-word vocabulary. Only which word wins changes.
- Why the current run of publishes still times out.

## Risks and unknowns

**The cap can spend itself on the youngest waiting periods.** Two lists appended would let three young lane findings defer a week-old approval without a trace. The rule is that the merged list is ordered oldest first and deduplicated before the cap. Check: a night with findings from both questions, more than the cap, sends at most the cap, names the oldest first, and names the rest as deferred with nothing missing from both.

**The same key can arrive twice.** A stalled approval whose role never wrote since the approval clock is a finding from both questions: same merge request, role, label and clock. If it consumes two sends or two lines, the second wake is noise the ledger cannot explain. Check: that merge request produces one request and one attempt entry.

**A ledger built from the lane list would prune every stall.** `nextAttempts` keeps only the keys tonight's findings hold. Passing lanes alone would drop an accepted stall attempt and drive it again every night, which is the failure this task removes. Check: the night after a sent stall keeps its entry and escalates.

**The relay's merge request read drops the fields a refusal needs.** `defaultReadMr` returns id, labels, state, title and URL only, and the handler's re-check never sees `has_conflicts` or `detailed_merge_status` today. Check: a handler fixture whose merge request is conflicted with a failed head pipeline wakes with `conflict` in the prompt. Fallback: the wake names the stopped merge step and no refusal, rather than inventing one.

**The pipeline list is not ordered.** Naming `pipeline` from an older failed run while the head is green is the same falsehood as hiding the conflict. Check: a fixture whose newest pipeline is successful and whose older one failed wakes with no `pipeline` refusal. Fallback: when the newest cannot be determined, name no refusal.

**The wake's clock must be the label it names.** The relay's label-event read answers the newest `add` of any status label the merge request still carries. A stall sentence pairing `status::approved` with a different label's timestamp would be the same class of wrong fact. Check: a fixture carrying two status labels, the other added later, still names the approval label and its own clock.

**The relay cannot be handed the report's word, and must not claim it.** The request body carries project, merge request and role, and the route refuses anything else, so the relay recomputes the refusal from its own read. The two reads are minutes apart and may disagree. Check: a fixture where the job's finding is a conflict and the relay's read reports the merge as mergeable names no refusal, and the sentence never says the report printed it. The acceptance criteria speak of the ranking, not of an identical word.

**The labels can move between the job's read and the relay's re-check.** The relay refuses and the ledger records a refusal, so tomorrow tries again. Check: a handler test whose labels name another role refuses and creates no session, and the job test records that refusal as no attempt.

**An unreadable approval clock has no key.** The report already counts such a merge request at age 0 and says the history was unreadable. Keyed with an empty clock it would never read back, so it would be woken every night and never escalated. Check: a failed approval-history read drives nothing and still files the issue.

**A GitLab string must never become prompt text.** The refusal reaches a role's prompt, and `detailed_merge_status` is a host-supplied string. Check: the ranking returns only the four known words or nothing, and a handler fixture with an unrecognised merge status produces a prompt with no copy of it.

## Dependencies

None blocking. The lane re-drive and its ledger landed in `!251`. `KIT_WEBHOOK_URL`, `KIT_WEBHOOK_TOKEN` and a numeric `CI_PROJECT_ID` already reach the job, and the relay route and a default pipeline read already exist. The reporting side needs no new GitLab call: the approval loop already reads the label events for the age it prints and the pipelines for the reason, and the label rule needs only the labels it has.

## Approach

The decision learns no second kind. An approved stall becomes the finding the lane path already uses: merge request, role, status label, clock. Its age rides along for ordering only. Both questions' findings are merged, deduplicated by key before the cap, and ordered oldest first before the plan is made, so one list and one ledger describe the night and a slot cannot be spent twice on one waiting period.

The approval question already reads the newest `add` of the approval label for the age it prints; that timestamp is the stall's clock. The role comes from the same label rule the relay re-checks before it accepts a re-drive. The person-held filter the lane question already exports applies unchanged, and a draft is excluded for the same reason: neither is a waiting period a wake can end.

One ranking function turns the three signals the report already reads (`has_conflicts`, `detailed_merge_status`, the head pipeline) into the one-word refusal, with conflict from either signal ahead of a failed pipeline. The relay calls the same function on what it reads, so the two cannot disagree about precedence. It can see different state, so the wake sentence is written to stay true either way: it names the stopped merge step and the clock, and names a refusal only when its own read produces one.

The relay decides a wake is a stall from the labels it already validates: an approval status is present. It derives the refusal from the merge request's own fields and its newest pipeline, and takes the clock from the newest `add` of the approval label it names. If it can read neither, the wake names the stopped merge step and the clock without inventing a reason. The sentence a re-driven role wakes with stays where it is composed today, so no field is added to a re-drive request or to the persisted wake context.

Rejected: passing the reason from the job. The route refuses unknown fields precisely so a token holder cannot put words into a role's mouth, and a reason field would reopen that. Rejected as well: a second ledger reason field; the issue's line already carries the printed word, and the marker's comma-separated format stays as it is.

## Acceptance criteria

- A night whose only finding is an approved stall with a role and a readable clock sends one re-drive request for that role and records the key's clock, night and outcome in the issue.
- The same finding the next night, on the same clock, sends nothing and the issue's re-drive lines say the merge request needs a person.
- An approval clock that moved, because the status was removed and re-added or a later approval was added, is a new key, driven once; the old key's record does not block it.
- A merge request found by both the lane and the approval question produces one request and one attempt entry.
- A night with findings from both questions and more findings than the cap sends at most the cap, spends it on the oldest waiting periods first, names the rest as deferred, and leaves no finding out of both the sends and the deferrals.
- An approved merge request whose labels name no role, whose approval clock is unreadable, which is a draft, or which carries `human::question` or `status::blocked`, sends nothing, records no attempt, and is still named in the issue.
- A stall whose labels report a conflict and whose head pipeline failed prints `conflict` in its line; `pipeline` remains the reason when no conflict signal is present; `checking` and `blocked` rank where they rank today.
- A stall wake names the approval label, its clock, the stopped merge step and the refusal its own read produces; a lane wake keeps the sentence that no note appeared since the clock; neither wake carries the other's sentence.
- A stall wake whose read yields no refusal, because the merge fields or the pipelines were unreadable or the merge reports no blocking status, names no refusal and still names the stopped merge step and the clock.
- The relay refuses a request carrying any field beyond project, merge request and role, and refuses a role the labels no longer name, dispatching nothing.
- The night writes the issue and one request per driven key and nothing else: no label, no merge request comment, no merge, no undraft, no `human::question`.

## Proof

- `npx vitest run src/integration/approved-merge-latency.test.ts src/integration/stall-redrive.test.ts scripts/report-stalled-merges.test.ts relay/server.test.ts` passes, with cases for: a conflict beside a failed pipeline, and a failed pipeline with no conflict signal; a night whose only finding is a stall; the next night on the same clock; the clock moving; one finding from both questions; person-held, draft, roleless and unreadable-clock stalls; the cap across both lists; a stall wake, a lane wake, and a refusal the relay could not read.
- `npm run check:types` and `npm test` pass.
- The report's stub grows a pipeline answer per merge request for the conflict-versus-pipeline cases, and a fixture whose newest pipeline is green with an older failure proves the relay names no `pipeline`.
- A hand run of `node --experimental-strip-types scripts/report-stalled-merges.ts --project slopkit/agency --no-issue` on the next live night prints the stalled approval's line with `conflict` as its reason, and the following scheduled run's trace and issue marker show the one drive and then the escalation.

## Open decisions

None.
