---
title: A blocked task stays at draft and names its unmerged blockers
status: "status::draft"
kind: task
parent: steward-a-task-waits-for-its-blockers
spec: steward-a-task-waits-for-its-blockers
source_mr_iid: 446
split_from_mr_iid: 446
mr_iid: 468
---
# A blocked task stays at draft and names its unmerged blockers

**Outcome:** a task plan header records its blocking merge requests in the flat `blocked_by` comma list, and every agent handoff on the `draft → ready` edge holds a task with an open, closed-without-merge or unreadable blocker (or an unparseable list, or an unreadable plan) at `status::draft`, posts one comment naming each unmerged blocker and its state, and asks no person; a fresh session or a retry while the newest waiting comment names the same blockers and states posts no second comment.
**Spec:** [SPEC.md](../../../specs/steward-a-task-waits-for-its-blockers/SPEC.md), Implementation Decisions and Testing Decisions.
**Epic:** [A task with an open blocker waits at draft until the blocker merges](../../epics/steward-a-task-waits-for-its-blockers/plan.md), task 1 of 3. Read the epic first; it carries the full risk list and unchanged-suite pin.

## Problem and evidence

Epic `!428` merged on 2026-12-28 with four ordered tasks whose plans named their dependency only in prose. Its four planners moved every task to `status::ready` within thirteen minutes, and the developer of task 4 (`!445`) at 10:32:36 found tasks 1 to 3 still open, applied `human::question` and implemented nothing. The plan's `Dependencies` section said the order; nothing in the handoff read it.

The task plan header today is read by a flat-key frontmatter parser (`src/sync/frontmatter.ts`). It maps a YAML block list to an empty string, and it maps a one-number value to a number, so a gate that trusted its scalar value would either silently hand off a blocked task or fail on the common single-blocker case. The `draft → ready` edge is shared by planner, scaffolder and janitor (`src/gitlab/status-machine.ts`), the agent path runs through `setStatus` and the operator's console runs through `setStatusAny` (`src/tools/core/set-status.ts`), so a check wired to one role or one path would leave the others open.

## In scope

- A task plan header key `blocked_by`: comma-separated positive merge request numbers on one line (`blocked_by: 442,443` or `blocked_by: 442`), whitespace allowed around commas and at the ends, quoting optional. Absent or empty means no blockers. Duplicates collapse to one blocker. Any other present value, including zero, a negative number, an empty item such as `442,,443` or a trailing comma, non-numeric text, a value continued on another line, or a YAML block list, is unparseable.
- A shared parser for that key that reads numbers only in the same project and gives tasks 2 and 3 the same contract, plus a way to add, replace or remove the key without rewriting the file's other bytes or keys.
- A handoff decision over a blocker list and the states read for those merge requests: all merged proceeds to `status::ready`; any open, closed without merging, or unreadable blocker, or an unparseable list, keeps the task at `status::draft`, names each unmerged blocker with its state (or says the list is unreadable), says the task will be handed off once its blockers merge, and asks no person. An absent list or every blocker merged moves as before.
- The check runs before the status write on every agent `draft → ready` move (planner, scaffolder and janitor). It reads the task plan from the merge request's own branch, locating the task plan among the merge request's changed files, so a plan edited locally but not pushed does not change the decision and a role without a checkout reads the same file. A merge request with no task plan file (`kit::spec`, `kit::refactor`) moves as before. A `kit::task` merge request whose task plan file exists but cannot be fetched stays at draft and reports the plan as unreadable.
- The operator console path skips the check so a person can approve with an open blocker. A refused agent handoff returns a result that says the task stayed at draft and names the blockers and the comment posted, not a thrown error, so the agent stops without retrying or asking a person.
- Cross-session dedupe: the waiting comment has a stable form the check writes and reads, and the check compares the newest waiting comment posted by this check, whichever agent role posted it. When it already names the same blockers and states, no second comment is posted; when a blocker state changed, one new comment names the new states. A planner's other note on the task (an announcement, a plan summary, a reply to a person) never suppresses the first waiting comment.
- Planner guidance for filling the header, taking the tasks named in the epic plan's `Blocked by` cell for that task and resolving each to its merge request in the same project; empty when the epic has no order or a named blocking task has no merge request. The guidance is mirrored into the operator layer and both copies change in the same commit.

## Out of scope

- Any relay dispatch, merge wake, close wake, scanner or preflight change: tasks 2 and 3 own those.
- Any new status label or an agent-settable `status::blocked` edge.
- Moving a task already at `status::ready` back to draft, or backfilling open task merge requests.
- Cross-project blockers, blockers that are not merge requests, dependency cycles, or edits to an epic plan.
- Changes to `status-machine.ts` edges or to other transitions.

## Risks and unknowns

- **A YAML block list must not read as empty.** The existing flat parser maps `blocked_by:` followed by `- 442` lines to an empty string, indistinguishable from an absent or empty key. Reading the key's raw header lines, not only its parsed scalar, is what separates the two. Check: a block-list fixture, an indented continuation and a trailing comma hold at draft and report the list unreadable; absent and empty keys move through; a bare `blocked_by: 442` is one blocker; duplicates collapse; quoted and unquoted lists read alike. Fallback: none; present but unparseable is a refusal, not an empty list.
- **The plan read and the local checkout can disagree.** The handoff gate reads the task plan from the merge request's branch, not the session working tree. A planner that edited the plan locally without pushing gets the branch's list; a forge failure on a task plan that exists must not be mistaken for an absent list. Check: an unpushed local edit does not change the decision; a failed plan fetch on a `kit::task` merge request holds at draft and reports the plan unreadable; a `kit::spec` or `kit::refactor` merge request without a task plan file still moves to ready. Fallback: for an unreadable task plan, refuse rather than hand off.
- **A reader failure must not throw or ask a person.** An unreadable merge request (not found, forbidden, network or timeout) counts as not merged. A failed waiting-comment write must not let the move through: the task stays at draft and the result says the note could not be written, so a later retry posts it once. Check: injected forge failures on the blocker read, the plan read and the comment write leave the task at draft with no `status::ready`, no throw, no `human::question`.
- **The gate sits before the status write and runs across durable steps and sessions.** It must answer with the blocking states instead of throwing, and dedupe against the newest waiting comment rather than one call in the session. Check: an open-blocker handoff posts one comment and writes no `status::ready`; a fresh session call with the same newest waiting comment posts no second comment; a replay after the comment landed posts none; a changed blocker state posts one updated comment; the all-merged case moves to ready and asks no person.
- **Waiting-note identity across identity modes and roles.** In single-identity mode every agent posts as one account, so role detection uses the existing note role marker, not the author login. The check's own waiting comment is recognisable by its form, not by any planner prose, and a waiting comment posted by a scaffolder or janitor refusal counts as the same wait for a later planner. Check: a preceding planner announcement does not suppress the first waiting comment; the second attempt posts none; a waiting comment from another agent role suppresses a duplicate.
- **Every role on the edge needs the check, and the console must skip it.** Check: scaffolder, planner and janitor moving a blocked task to ready are refused alike; a blocker-less spec or refactor MR moves unchanged; the operator console path writes ready with an open blocker.
- **The guidance has two mirrored copies.** The operator-skills drift test fails when they differ byte-for-byte. Check: the mirror test passes after the guidance change.
- **One header contract, two surfaces.** The relay scan in tasks 2 and 3 reads the same parser. Check: a fixture built from a real task plan header drives this handoff decision, and the parser is a standalone seam tasks 2 and 3 call without reimplementing the syntax.

## Dependencies

None. Task 2 builds on this header contract and parser, and task 3 reuses the cross-session comment rule.

## Approach

Put the blocker-list parse, serialize and handoff decision in one module separate from the status tools. The decision takes a parsed list (or an unparseable marker) and the states read for its merge requests, so a test drives it without a forge. The gate in the agent status path runs only on `draft → ready`, before the label write, reads the plan and each blocker's state through the forge already on the tool context, and returns a hold result instead of throwing. The operator path does not call the gate.

The waiting comment is written in a form the check can read back, so the dedupe compares the newest waiting comment's blocker numbers and states rather than matching arbitrary planner prose. Read and comment steps run through the durable step runner so a replay does not repeat the side effect, and the dedupe covers a retry across sessions as well. Rejected: parsing the prose `Dependencies` section at handoff time; that is not mechanical and differs per plan. Rejected: reading the plan from the session working tree; it can differ from what the merge request shows. Rejected: throwing on refusal; a thrown error invites a retry or a question.

## Acceptance criteria

- Given a task plan whose header lists a blocker that is open, when any agent role on the `draft → ready` edge (planner, scaffolder or janitor) tries to move it to ready, the merge request stays at `status::draft`, one comment names each unmerged blocker with its state, the comment says the task will be handed off once its blockers merge, no `human::question` is applied, and the tool result says the task stayed at draft and names the blockers.
- Given a task plan whose blocker is closed without merging, or whose blocker state cannot be read (not found, forbidden or a failed read), the same handoff leaves the task at draft and the comment names that blocker's state as closed without merging or unreadable.
- Given a task plan whose header has `blocked_by` present but unparseable, including a YAML block list, a value continued on another line, an empty item, a trailing comma, zero or non-numeric text, the task stays at draft and the comment reports the list as unreadable rather than handing off. A block list of one or more entries is refused, not treated as an empty list.
- Given a task plan whose header has `blocked_by: 442` (one number), `blocked_by: 442,443` with spaces around the comma, a quoted list, or a repeated number, the parser reads the expected set of blockers; a repeated number counts once.
- Given a task plan whose blockers have all merged, or whose blocker list is absent or empty, an agent move reaches `status::ready` as before and asks no person. A `kit::spec` or `kit::refactor` merge request with no task plan file moves as before. A person's console approval moves a task with an open blocker to ready.
- Given a `kit::task` merge request whose task plan file exists on the branch but cannot be fetched, the handoff stays at draft and reports the plan as unreadable. An edit to the local plan that was not pushed does not change the decision.
- Given a waiting task whose newest waiting comment already names the same blockers and states, when a fresh planner session or a replay tries the handoff again, the task stays at draft and no second comment is posted. When a blocker state changed, one new comment names the new states. A planner's earlier non-waiting note does not suppress the first waiting comment, and a waiting comment posted by another agent role counts as the same wait.
- Given the blocker read fails, or the waiting-comment write fails, the handoff still leaves the task at draft with no `status::ready` and no `human::question`, and returns a result instead of throwing; a later retry posts the waiting comment once.
- Given an epic plan with a `Blocked by` cell, when the planner deepens a later task plan, the task header lists the merge requests of the named blocking tasks in the same project; when the epic has no order or a named blocking task has no merge request, the list is empty.
- The header parse and write keep a real task plan's other keys and bytes unchanged, and adding, replacing or removing `blocked_by` leaves the other bytes alone.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- Direct cases at the decision seam cover: all merged, one open, one closed without merging, one unreadable (including not found and a failed read), an absent list, an empty list, a present unparseable list including a YAML block list and an indented continuation, and the parse boundaries (single number, spaces, quotes, duplicates, empty item, trailing comma, zero, non-numeric). Each waiting result names every unmerged blocker and its state; each ready result moves.
- Direct cases at the handoff path cover: open blocker writes one comment and no `status::ready` and returns the hold result; fresh session and replay with the same newest waiting comment post no second comment; a changed blocker state posts one updated comment; a prior planner announcement does not suppress the first waiting comment; a waiting comment from another role suppresses a duplicate; all merged moves to ready and asks no person; each agent role on the edge is refused alike; the operator console path writes ready with an open blocker; existing handoff and question cases unchanged.
- Injected forge failures cover a failing blocker read, a failing task plan fetch and a failing comment write: no throw, no `status::ready`, no `human::question`, and a retry posts the comment once.
- Plan-source cases cover a local edit that was not pushed leaving the branch decision unchanged, and a `kit::spec` or `kit::refactor` merge request without a task plan file moving to ready.
- Header round-trip cases keep numbers and other keys unchanged, and adding, replacing or removing `blocked_by` leaves other bytes untouched.
- `git diff main..HEAD -- src/gitlab/status-machine.test.ts` is empty; the status-machine suite stays unchanged.
- The operator-skills mirror test and the planning guidance test pass after the guidance change.
- A fixture built from a real task plan header drives the handoff decision, and the parser is exported as a standalone seam so tasks 2 and 3 call it without reimplementing the syntax.

## Open decisions

None.
