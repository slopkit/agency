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

**Outcome:** the nightly stall report asks a third question, which open work merge request has sat on a status label for twelve hours or more without a report note from the role that label names, and files the answer in the ledger issue it already keeps. A `split` or `epic-split` dispatch the runtime refuses leaves one note on the merge request the merge came from, in the shape agent wakes already get.
**Spec:** `.slopkit/specs/steward-the-lane-that-never-started/SPEC.md`, user stories 1 to 3.

## Problem and evidence

`!229` was opened 2026-11-15T07:21:12 with `kit::refactor,status::ready-for-review`. Its pipeline went red at 07:31:36, the relay tried three times to wake the developer for the failure, every attempt answered `503`, and the last left `Dispatch to developer failed: trigger failed name=agency-102-229-developer status=503` on the merge request, authored as the developer. The transcript store holds no developer conversation for `!229`. At the 2026-11-16T02:03 run it had been `status::ready-for-review` for 18 h 42 m with no agent having run on it.

Every reader said it was fine. The nightly report only looks at `status::approved` / `status::deploy-approved`, so it printed `0 approved merge request(s) with no merge step` and that was true. The relay console called `status::ready-for-review` "Reviewing. The next agent will pick it up." when no next agent existed. `updated_at` moved to 07:32:14 because the failure note counts as activity.

Two details in that note matter to the fix and are easy to get wrong. The role the label names for `status::ready-for-review` is the reviewer (`roleFromLabels` answers before it looks at `kit::*`), so the note on `!229` was authored as a role the label does not name; authorship alone would already clear that one. The case that needs the sentence rule is the symmetric one: a `kit::task` at `status::approved` names the tester, and a refused tester wake writes a note as the tester, which any plain "did this role comment" read counts as work.

The report's ledger has the same blind spot for a second question. `syncStallIssue` treats an empty stall list as a clean night and closes the tracker, so a lane finding written into the body beside an empty approval list would be closed by the run that wrote it.

The merge-time half has no note at all. `!228` merged at 2026-11-15T07:26:03 into a runtime that was refusing wakes; no plan carries its slug, no merge request mentions it, and there is no failed dispatch in its history. `!222` (merged 2026-11-14T09:02:25, still carrying `status::draft`) is in the same position.

## In scope

**The third question.** The report reads the open merge requests itself, one plain open listing filtered locally to a `kit::*` work label plus a `status::*` label, because the approval-labelled read asks about two labels that everything in this question is earlier than. For each candidate:

- The role that owes the next move is the one the relay's own label rule picks, reused from `roleFromLabels` rather than restated. A label set that rule answers `null` for is not a finding, so a `kit::spec` at `status::ready` waits for a person and is left alone.
- `human::question` and `status::blocked` are excluded. Both say the merge request waits on a person.
- The clock is the newest `add` of a status label the merge request currently carries, never `updated_at`. With two status labels present the newest `add` wins and the finding names that label, so the line and its age describe the same event.
- A merge request with no recorded `add` for its status is unjudged, not aged zero. This is the opposite of the approval question on purpose: there the age is a side note, here the age is the finding's own evidence, and printing `0h` for a merge request whose history could not be read would be a claim nobody made.
- "Did that role run" means a note authored by that role's `kit-*` identity after the clock, which is not a system note, not the start note a run posts before the read that takes minutes, and not the relay's dispatch-failure sentence. The sentence is excluded by body before authorship is weighed, because the note poster falls back to the documenter token and then the bot token when a role's own PAT is absent, so a failure note can be authored as an identity that is not the one that failed.
- The age is measured in whole hours and named at twelve or more, the same arithmetic the approval question uses, so two horizons cannot disagree about the boundary. The approval question keeps its twenty-four.
- A finding names the merge request, the status label, the role that owes the move and how many hours it has owed it.
- The horizon is this question's own input. The CI job passes `--min-age-hours 24` for the approval question and that flag must not silently become the lane horizon.
- The run's own trace line gains this question's counts (candidates, findings, unjudged) beside the read and scan counts it already prints, so a narrow or partly unreadable pass says so.

**The ledger stays one issue.** The lane findings get their own marker and their own lines, the way the merged-with-status list already does, so a change in one question is not read as a change in the other. The issue stays open while either question has findings, and closes only on a night where both are clean and no candidate was left unjudged. Its heading sentence names both questions, and an already-open tracker keeps the title it has.

**The merge-time sentence.** A `split` or `epic-split` dispatch the runtime refuses (a trigger that threw, a create that never became ready, a refused prompt) leaves exactly one note on the merge request the merge came from, naming the scaffolder and the reason. Delivery, not "does this wake owe a reply", gates it, so the silent-wake path keeps its split exemption and a delivered split still writes nothing. The existing once-per-wake key stays as it is. A wake with no source merge request, or a relay with no token for it, skips the note and says so in the relay log. The `❌` wake marker is unchanged: it answers a comment a reader is watching, and a split has no such comment.

**One sentence, two readers.** The failure text is built by one exported function where the relay writes the note and recognised by one predicate where the report reads notes, in the module that already holds the wake predicates and that `src/agents/shared.ts` already imports across that boundary. Recognition matches the fixed head of the sentence and the role in it, not the whole string, because the detail after the colon is runtime text.

## Out of scope

- Re-driving a lost wake. Naming the stall is the whole of this change.
- Nightly detection of a merged spec or epic with no successor, which belongs to `steward-the-window-that-vanishes-with-its-report`.
- Why the runtime answered 503 for 25 s on 11-15 and 524 on 11-14.
- Widening the note to `wipe`, `document`, or the conversation roles. A documenter wake on a branch push has no source merge request to write to, and a wipe never prompts.
- The relay console's "the next agent will pick it up" line, and the `publish-agents` timeout flake that reddened `!229`.
- Any write to a named merge request, and any wake sent from the report.
- Renaming a tracker that is already open.

## Risks and unknowns

- **Two gates share one predicate today.** `shouldNotifyMissingReply` gates both the refused-dispatch note and the silent-wake detector. Widening it for split would make a delivered split that stayed quiet post a note the next night, which is the noise this must not add. The check that exposes it: a split dispatch that is delivered and then silent writes nothing, asserted beside the refused case in the dispatch suite.
- **An existing test asserts the opposite of the new behaviour.** The dispatch suite's "does not note the MR for a wake that owes it nothing" proves a throwing split writes no note and no marker. It flips. The replacement has to carry what it protected: `wipe` and `document` still write nothing, and the marker still stays off.
- **The ledger closes on an empty approval list.** `syncStallIssue` decides open or closed from the stall array alone. A lane finding would be written and closed in the same call. The check: one night with a lane finding and no approval finding leaves the issue open; the mirror case does too.
- **The role table drifts.** A second copy of label to role would name a role nobody wakes. The check: a table-driven case over the rule's own matrix, so an edit to `roleFromLabels` that the report does not follow fails.
- **The notes read must be bounded honestly.** One read per candidate, and a long thread must not become an unbounded walk. Reading newest first and stopping once a note is older than the clock is the bound, and stopping early may only conclude "no note" when it actually reached the older notes. The check: a fixture whose one report note is the newest among a page and a half of notes.
- **Overlap with the approval question.** An approved merge request with a red pipeline can be named by both questions. Two facts, so two lines: one says nobody will merge it, the other says nobody was asked. Accepted rather than deduplicated; the horizon and the one-comment-per-change ledger bound the cost.
- **A role can act without a note.** A run that edits and exits without commenting would be named every night. Bounded by the horizon and one ledger line per change; if the first nights are noisy the fix is a longer horizon, not a quieter report.
- **The widened note lands where people read.** Its body carries the same runtime `detail` agent wakes already carry. If a trigger error can embed a credential, this change widens where that text appears, so the note detail must pass the same token redaction the failure marker already applies, and recognition by prefix means redaction cannot break the report's read.
- **A failed event or note read must not invent a finding and must not fail the job.** A candidate whose reads failed is not named, counts as unjudged in the trace, exits 0, and keeps an open tracker open.

## Dependencies

None to start. `durable-split-intents` (`!70`, epic from `!68`) also owns a note on a split that never delivered, but its note is the abandonment note after its own retries. Whichever lands second reuses this sentence instead of adding a second one. No retry, durable intent or dashboard row here.

## Approach

The judgement belongs with the report's existing decisions: a pure function over what GitLab said, beside `stalledApprovedMerges`, tested with a fake client rather than a live query. The script does the reads, the role lookup comes from the relay's own rule, and the note predicate is assembled from the predicates that already exist (`isKitAgentNote`, `isKitAgentReportNote`) plus the shared sentence. Rejected: a separate script, which would need its own ledger and its own schedule to answer a question about the same merge requests.

The ledger grows a second digest and marker the way the merged-with-status list did, and its close condition reads both findings before deciding, because "nothing to report" now needs both answers to be empty and both reads to be complete.

The merge-time half widens the existing undelivered-note path rather than adding a second one. What changes is which modes may use it, and that gate is about delivery. The reply-expecting predicate keeps its current answers, so the two facts stay separate predicates over separate inputs rather than one flag read two ways.

## Acceptance criteria

- A nightly run names an open `kit::refactor` at `status::ready-for-review` for 18 h whose only note since that label is the relay's dispatch-failure sentence, with `!229`, `status::ready-for-review`, `reviewer` and `18h`.
- A `kit::task` at `status::approved` whose only note since that label is `Dispatch to tester failed: …` is named with `tester`.
- A role that posted a report note after the clock is not named, whether or not other roles also commented.
- A role that posted only its start note and then died is still named.
- A `kit::spec` at `status::ready`, whose labels name no role, is not a finding.
- A candidate carrying `human::question`, or `status::blocked`, is not named.
- A candidate whose clock is twelve or more hours old is named; one younger than twelve hours is not; the approval question's own horizon is unchanged by this.
- A candidate with no recorded status `add` is not named and is counted among the unjudged.
- The lane findings reach the same issue as the approval findings, in their own section, comment once per change, and the issue closes only on a run where both questions are clean.
- A run that named a lane finding with no approval finding leaves the issue open, and the reverse holds too.
- When one candidate's label-event or note read fails, the run exits 0, names no finding for it, prints it among the unjudged, and does not close an open tracker.
- Merging a `kit::spec` whose split the runtime refuses leaves one note on that merge request naming the scaffolder and the reason; the same holds for a `kit::epic` and its epic-split.
- A split that was delivered writes nothing to the merge request, even when the run stays silent; a `wipe` and a `document` wake that fail still write nothing.
- The same refused wake cannot post twice.

## Proof

- `npm run lint`, `npm run check:types`, `npm test` green.
- The report suite's fake client answers the open listing, label events and notes for the cases above: the 18 h `!229` shape, the approved-task-and-tester-sentence shape, the report-note and start-note cases, the no-role and excluded-label cases, the twelve-hour boundary from both sides, two status labels with only one `add` recorded, the no-event case, and the unreadable-read case.
- The ledger suite proves both directions of the open/close condition, with one finding type present at a time, including a description written before the lane marker existed.
- A table-driven case runs the label matrix through `roleFromLabels` and the report's role lookup and asserts they agree, so a copy that drifts fails the build.
- The dispatch suite asserts the note for `split` and `epic-split`, asserts nothing for a delivered split, and keeps `wipe` and `document` silent. No test reaches a real runtime or GitLab.
- One test per side of the shared sentence: the text the relay writes is the text the report ignores, a failure note authored as the named role still does not count as its work, and a report note from the same role that is not that sentence does count.
- A dry run of the report against this project, `node --experimental-strip-types scripts/report-stalled-merges.ts --no-issue`, prints the new counts and reaches GitLab.
- The merge-time half shows first on a main pipeline and a real merge; the merge request says so rather than faking it.

## Open decisions

- None. The twelve-hour horizon, naming at twelve or more, the unjudged direction for an unreadable or undocumented clock, and the separate horizon input are settled here and by the spec's own notes.
