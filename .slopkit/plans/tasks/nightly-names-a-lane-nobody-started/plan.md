---
title: The nightly report names a work merge request whose status role never ran, and a refused split says so where it happened
status: "status::draft"
kind: task
spec: steward-the-lane-that-never-started
source_mr_iid: 232
split_from_mr_iid: 232
mr_iid: 234
---
# A work merge request whose status role never ran is named the next night, and a refused split says so where it happened

**Outcome:** the nightly stall report asks a third question — which open work merge request has sat on a status label for over twelve hours without a report note from the role that label names — and files the answer in the one ledger issue it already keeps. A `split` or `epic-split` dispatch the runtime refuses leaves one note on the merge request the merge came from, the same way an agent wake does today.
**Spec:** `.slopkit/specs/steward-the-lane-that-never-started/SPEC.md` (MR !232), user stories 1–3.

## Problem and evidence

`!229` was opened 2026-11-15T07:21:12 with `kit::refactor,status::ready-for-review`. Its pipeline went red at 07:31:36, the relay tried three times to wake the developer, every attempt answered `503`, and the last one left `Dispatch to developer failed: trigger failed name=agency-102-229-developer status=503` on the merge request, authored as the developer. The transcript store holds no developer conversation for `!229`. At the 2026-11-16T02:03 run it had been `status::ready-for-review` for 18 h 42 m with no agent having run on it.

Every reader said it was fine. The nightly report only looks at `status::approved` / `status::deploy-approved`, so it read `0 approved merge request(s) with no merge step` and that was true. The relay console called `status::ready-for-review` "Reviewing. The next agent will pick it up." when no next agent existed. `updated_at` moved to 07:32:14 because the failure note counts as activity.

The merge-time half has no note at all. `!228` merged at 2026-11-15T07:26:03 into a runtime that was refusing wakes; no plan carries its slug, no merge request mentions it, and there is no failed dispatch in its history — today's review cannot say whether the wake was refused or never sent. `!222` (merged 2026-11-14T09:02:25, still carrying `status::draft`) is in the same position.

## In scope

**The third question.** The report reads the open work merge requests itself — one plain open listing, filtered locally to `kit::*` work labels plus a `status::*` label — because the approval-labelled read it already does asks about two labels that everything in this question is earlier than. For each candidate:

- The role that owes the next move is the one the relay's own label-to-role rule picks for those labels. Labels naming no role (a `kit::spec` at `status::ready`) are not findings.
- `human::question` and `status::blocked` are excluded: both say the merge request waits on a person.
- "Did that role run" means a note authored by that role's identity after the newest `add` of the current status label, and a *report* note: not a system note, not the start note a run posts before the read that takes minutes, and not the relay's dispatch-failure sentence. Authorship stays the existing predicate's job rather than a second reading of what a note means.
- The age is measured from that label `add` event, never from `updated_at`. Over twelve hours is old enough to name; the approval question keeps its twenty-four.
- A finding names the merge request, its status label, the role that owes the move, and how many hours it has owed it.
- Findings join the existing ledger and its comparison key: one issue, one comment per change of findings, closed on the first clean night. The read and scan counts the run already prints gain this question's own counts, so a narrow or partly unreadable pass says so.

**The merge-time sentence.** A `split` or `epic-split` dispatch that the runtime refuses — the throw path, a create that never becomes ready, a refused prompt — leaves exactly one note on the merge request the merge webhook came from, naming the scaffolder and the reason, in the same shape the agent wakes already get. Delivery, not "does the wake owe a reply", is what gates it: a split owes the merged merge request no reply and still has a place to write. A delivered split writes nothing. The existing once-per-wake key keeps working, so one merge cannot note the same failure twice.

**One sentence, two readers.** The failure text is one exported value, built where the relay writes the note and recognised where the report reads notes, so the sentence the relay writes is the sentence the report ignores.

## Out of scope

- Re-driving a lost wake. Naming the stall is the whole of this change.
- Nightly detection of a merged spec or epic with no successor — that half belongs to `steward-the-window-that-vanishes-with-its-report`.
- Why the runtime answered 503 for 25 s on 11-15 and 524 on 11-14.
- Widening the note to `wipe`, `document`, or the conversation roles.
- The relay console's "the next agent will pick it up" line, and the `publish-agents` timeout flake that reddened `!229`.
- Any write to the named merge request, and any wake sent from the report.

## Risks and unknowns

- **The note gate is shared.** `shouldNotifyMissingReply` also gates the silent-wake detector, which must keep its exemption for split wakes — a split that ran and stayed quiet is normal, a split that never ran is not. The check that exposes a wrong widening: a split dispatch that is delivered and then silent must produce no note, asserted in the dispatch suite.
- **A role can act without a note.** A run that edits and exits without commenting would be named every night. Bounded by the twelve-hour horizon and one ledger line per change; the fix if the first nights are noisy is a longer horizon, not a quieter report.
- **The new read costs more calls.** Per candidate: one event read and one notes read. The check that exposes it is the run's own trace line pairing candidates with findings; the fallback is to keep the sweep inside the work labels the report already trusts rather than every open merge request.
- **A failed event or note read must not invent a finding.** The direction chosen: a candidate whose reads failed is not named, is counted in the trace as unjudged, and never fails the job — a report that goes red over its own read is worse than a line it skipped.

## Dependencies

None to start. `durable-split-intents` (`!70`, epic from `!68`) also owns a note on a split that never delivered, but its note is the *abandonment* note after its own retries; whichever lands second reuses this sentence instead of adding a second one. Do not add a retry, a durable intent, or a dashboard row here.

## Approach

The judgement belongs with the report's existing decisions — a pure function over what GitLab said, tested with a fake client, the way `approved-merge-latency` already is — so the read, the role lookup, the report-note predicate and the failure sentence are assembled at the edges and decided in one place. Rejected: a separate script, which would need its own ledger and its own scheduling to answer a question about the same merge requests.

The merge-time half widens the existing failure-note path rather than adding a second one. The note poster, the per-wake key, and the "no run reached the wake" marker already exist there; what changes is which modes may use them, and that gate is about delivery.

## Acceptance criteria

- A nightly run names an open `kit::refactor` at `status::ready-for-review` for 18 h whose only note since the label was set is the relay's dispatch-failure sentence: the issue gains a line with `!229`, `status::ready-for-review`, `developer`, and `18h`.
- A role that posted a report note after the label was set is not named.
- A role that posted only its start note and then died is still named.
- A `kit::spec` at `status::ready`, with no role in its labels, is not a finding.
- A candidate carrying `human::question`, or `status::blocked`, is not named.
- A candidate younger than twelve hours is not named.
- The findings reach the same ledger issue as the approval findings, comment once per change, and the issue closes on the first run with none.
- Merging a `kit::spec` whose split the runtime refuses leaves one note on that merge request naming the scaffolder and the reason; the same is true for a `kit::epic` and its epic-split.
- A split that was delivered writes nothing to the merge request, even when the run stays silent.
- The same refused wake cannot post twice.
- When a candidate's label-event or note read fails, the run still exits 0, names no finding for it, and prints it among the unjudged count.

## Proof

- `npm run lint`, `npm run check:types`, `npm test` green.
- The report suite's fake client answers the open listing, label events, and notes for the cases above — including the 18 h `!229` shape, the start-note case, the no-role and excluded-label cases, the twelve-hour boundary, and the unreadable-read case.
- The dispatch suite asserts the note for `split` and `epic-split`, and asserts nothing for a delivered split — no test reaches a real runtime or GitLab.
- One unit test per side of the shared sentence: the text the relay writes is the text the report ignores, and a report note from the same role that is not that sentence still counts as work.
- A dry run of the report against this project, `node --experimental-strip-types scripts/report-stalled-merges.ts --no-issue`, prints the new counts and reaches GitLab.
- The merge-time half shows first on a main pipeline and a real merge; the merge request says so rather than faking it.

## Open decisions

- None that block the plan. The twelve-hour horizon and the "excluded when unreadable" direction are the ones the spec and the risks above already fix.
