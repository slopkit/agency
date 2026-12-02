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

`!246` has sat at `kit::docs` and `status::approved` since 2026-11-22. The report named it on seven consecutive nights, and tonight's trace still reads `redrive: driven=0 skipped=0 escalated=0 deferred=0 refused=0 already=0`; the issue's marker is `<!-- attempts: -->`. The drive is handed the lane findings alone, so an approval never becomes a key ([`stall-redrive.ts`](../../../src/integration/stall-redrive.ts) keys the merge request, the role, the status label and its newest `add`; the caller passes `laneReport.findings`).

The line also names the wrong blocker. `!246` reports `detailed_merge_status: "conflict"` and a failed head pipeline, and the ranking asks about the failed pipeline before the authoritative merge status, so the issue says `pipeline`. A reader who repairs CI still meets the conflict.

The wake a person had to ask for is on the record: the documenter merged `main` on 2026-11-23 and stopped. The nightly prompt would tell it that no note from `@kit-documenter` has appeared since, which is false for that merge request.

## In scope

- An approved merge request the report already calls stalled, with a role its labels name and a readable approval clock, becomes a finding for the nightly decision. Its key is the merge request, the role, the approval status label and that label's newest `add`.
- The decision sends at most one wake per key to that role, under the existing cap, ledger and one-per-night rules. A skip or a refusal still burns no attempt.
- The ledger holds every finding the night considered, so an accepted stall attempt is still there the next night and becomes an escalation that says the merge request needs a person, instead of a second wake.
- A merge request found by both the lane question and the approval question is one key: one wake and one attempt entry.
- A stalled merge request whose labels name no role, whose approval clock the label history cannot supply, or which carries `human::question` or `status::blocked`, is still named in the issue but is not offered to the drive.
- The printed reason is `conflict` whenever either conflict signal says so, even beside a failed pipeline. `pipeline` stays the reason when no conflict signal is present and the head pipeline failed. Every other ranking is unchanged, and the reason stays one word.
- A stall wake says the merge step has been stuck since the clock and names the refusal the report printed. A lane wake keeps today's sentence that no note from the role appeared since the clock. Neither wake accepts text for the prompt from the caller.
- The night writes what it writes today: the issue, and one request per driven key. No label, no merge request comment, no merge, no undraft, no `human::question`.

## Out of scope

- `!246` itself. The first night after this lands drives it; what the documenter does with the wake is its own lane.
- The daily dispatch watch for a session that answers and does nothing (open spec `!267`), and the missing guardian pages for 2026-11-25 and 2026-11-27.
- Driving a key a second time, or on a schedule shorter than one waiting period.
- Any other change to the relay's re-drive route or its guards: same token gate, same live-state re-checks, same one wake per request.
- Re-driving a merge request a person holds or a draft, beyond not driving them.
- Why the current run of publishes still times out.

## Risks and unknowns

**Combining two lists changes what the cap reaches.** If stalls are appended after lanes, a night with three young lane findings can defer a week-old approval without saying so. Check: a night with findings from both questions and more than the cap sends at most the cap, names the rest as deferred, and loses nothing between the lists. Fallback: order the merged findings by age before the cap.

**The same key can arrive twice.** A stalled approval whose role also never wrote is a finding from both questions. If that consumes two sends or two lines, the second wake is noise the ledger cannot explain. Check: that merge request produces one request and one attempt entry.

**A ledger built from the lane list would prune every stall.** `nextAttempts` keeps only the keys tonight's findings hold. Passing lanes alone would drop an accepted stall attempt and drive it again every night, which is the failure this task removes. Check: the night after a sent stall keeps its entry and escalates.

**The relay's MR read may not carry the merge fields.** The wake can only name a refusal the relay can read. Check: the relay's default read passes the conflict signals and the head pipeline status; a handler test with a conflicted, red MR prints `conflict`. Fallback: the wake says the merge step stopped and that the refusal could not be read, rather than inventing one.

**The labels can move between the job's read and the relay's re-check.** The relay refuses and the ledger records a refusal, so tomorrow tries again. Check: a handler test whose labels name another role refuses and creates no session, and the job test records that refusal as no attempt.

**An unreadable approval clock has no key.** The report already counts such a merge request at age 0 and says the history was unreadable. Keyed with an empty clock it would never read back, so it would be woken every night and never escalated. Check: a failed approval-history read drives nothing and still files the issue.

## Dependencies

None blocking. The lane re-drive and its ledger landed in `!251`. `KIT_WEBHOOK_URL`, `KIT_WEBHOOK_TOKEN` and a numeric `CI_PROJECT_ID` already reach the job, and the relay route already exists.

## Approach

The decision learns no second kind. An approved stall becomes the same four-field finding the lane path already uses: merge request, role, status label and clock. Its age rides along for the issue line only. Both questions' findings are merged, deduped by key, and ordered before the cap, so one plan and one ledger describe the night.

The approval question already reads the newest `add` of the approval label for the age it prints. That timestamp is the stall's clock. The role comes from the same label rule the relay re-checks before it accepts a re-drive, which is also the rule that names the role in the existing lane findings.

One ranking function turns the three signals the report already reads (`has_conflicts`, `detailed_merge_status`, the head pipeline) into the one-word refusal. The relay calls that same function on the merge request it reads, so the line and the wake cannot name different refusals.

The relay decides a wake is a stall from the labels it already validates: an approval status is present. It derives the refusal from the merge request's own fields. The request body keeps project, merge request and role; no reason is accepted from the caller. If the relay cannot read a refusal, the wake names the stopped merge step and the clock without inventing a reason.

The wake sentence takes its premise from that decision. The lane keeps the sentence about no note since the clock. The stall names the stuck merge step and the refused merge.

## Acceptance criteria

- A night whose only finding is an approved stall with a role and a readable clock sends one re-drive request for that role and records the key's clock, night and outcome in the issue.
- The same finding the next night, on the same clock, sends nothing and the issue's re-drive lines say the merge request needs a person.
- An approval clock that moved, because the status was removed and re-added or a later approval was added, is a new key, driven once; the old key's record does not block it.
- A merge request found by both the lane and the approval question produces one request and one attempt entry.
- A night with findings from both questions and more findings than the cap sends at most the cap, names the rest as deferred, and leaves no finding out of both the sends and the deferrals.
- An approved merge request whose labels name no role, whose approval clock is unreadable, or which carries `human::question` or `status::blocked`, sends nothing, records no attempt, and is still named in the issue.
- A stall whose labels report a conflict and whose head pipeline failed prints `conflict` in its line, and `pipeline` remains the reason when no conflict signal is present.
- A stall wake names the stuck merge step, the clock and the refusal; a lane wake keeps the sentence that no note appeared since the clock; neither wake carries the other's sentence.
- The relay refuses a request carrying any field beyond project, merge request and role, and refuses a role the labels no longer name, dispatching nothing.
- The night writes the issue and one request per driven key and nothing else: no label, no merge request comment, no merge, no undraft, no `human::question`.

## Proof

- `npx vitest run src/integration/approved-merge-latency.test.ts src/integration/stall-redrive.test.ts scripts/report-stalled-merges.test.ts relay/server.test.ts` passes, with cases for a night whose only finding is a stall, the next night on the same clock, the clock moving, a finding from both questions, a conflict beside a failed pipeline, a person-held stall, an unreadable clock, a stall wake and a lane wake.
- `npm run check:types` and `npm test` pass.
- A hand run of `node --experimental-strip-types scripts/report-stalled-merges.ts --project slopkit/agency --no-issue` on the next live night prints the stalled approval's line with `conflict` as its reason, and the following scheduled run's trace and issue marker show the one drive and then the escalation.

## Open decisions

None.
