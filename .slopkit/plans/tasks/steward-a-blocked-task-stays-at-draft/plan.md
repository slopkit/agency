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

**Outcome:** a task plan header records its blocking merge requests in the flat `blocked_by` comma list, and every agent handoff on the `draft → ready` edge leaves a task with an open, closed-without-merge or unreadable blocker (or an unparseable list) at `status::draft`, posts one comment naming each unmerged blocker and its state, and asks no person; a fresh planner session posts no second comment while the newest planner note names the same blockers and states.
**Spec:** [SPEC.md](../../../specs/steward-a-task-waits-for-its-blockers/SPEC.md), Implementation Decisions and Testing Decisions.
**Epic:** [A task with an open blocker waits at draft until the blocker merges](../../epics/steward-a-task-waits-for-its-blockers/plan.md), task 1 of 3. Read the epic first; it carries the full risk list and unchanged-suite pin.

## Problem and evidence

Epic `!428` merged on 2026-12-28 with four ordered tasks whose plans named their dependency only in prose. Its four planners moved every task to `status::ready` within thirteen minutes, and the developer of task 4 (`!445`) at 10:32:36 found tasks 1 to 3 still open, applied `human::question` and implemented nothing. The plan's `Dependencies` section said the order; nothing in the handoff read it.

The task plan header today is read by a flat-key frontmatter parser (`src/sync/frontmatter.ts`), which maps a YAML block list to an empty string. A gate that treated an unparseable value as empty would silently hand off a blocked task. The `draft → ready` edge is shared by planner, scaffolder and janitor (`src/gitlab/status-machine.ts`), the agent path runs through `setStatus` and the operator's console runs through `setStatusAny` (`src/tools/core/set-status.ts`), so a check wired to one role or one path would leave the others open.

## In scope

- A task plan header key `blocked_by`: comma-separated positive merge request numbers on one line, whitespace allowed around commas (`blocked_by: 442,443`). Absent or empty means no blockers. Any other present non-empty value, including a YAML block list, is unparseable.
- A shared parser for that key that reads numbers only in the same project and gives tasks 2 and 3 the same contract, plus a way to add or replace the key without rewriting the file's other bytes or keys.
- A handoff decision over a blocker list and the states read for those merge requests: all merged proceeds to `status::ready`; any open, closed without merging, or unreadable blocker, or an unparseable list, keeps the task at `status::draft`, names each unmerged blocker with its state (or says the list is unreadable), says the task will be handed off once its blockers merge, and asks no person.
- The check runs before the status write on every agent `draft → ready` move (planner, scaffolder and janitor). A merge request without a blocker list moves as before, and the operator console path skips the check so a person can approve with an open blocker.
- Cross-session dedupe: the check compares the newest planner note on the task; when it already names the same blockers and states, no second comment is posted; when a blocker state changed, one new comment names the new states.
- Planner guidance for filling the header, taking the tasks named in the epic plan's `Blocked by` cell for that task and resolving each to its merge request in the same project; empty when the epic has no order or a named blocking task has no merge request. The guidance is mirrored into the operator layer and both copies change in the same commit.

## Out of scope

- Any relay dispatch, merge wake, close wake, scanner or preflight change: tasks 2 and 3 own those.
- Any new status label or an agent-settable `status::blocked` edge.
- Moving a task already at `status::ready` back to draft, or backfilling open task merge requests.
- Cross-project blockers, blockers that are not merge requests, dependency cycles, or edits to an epic plan.
- Changes to `status-machine.ts` edges or to other transitions.

## Risks and unknowns

- **A YAML block list must not read as empty.** The existing parser is flat-key only. Check: a block-list fixture keeps the task at draft and reports the list unreadable, while quoted `status`, `spec`, `split_from_mr_iid` and `mr_iid` in real headers load unchanged; adding or removing the key leaves other bytes of the file alone and a round trip yields the same numbers. Fallback: none; present-non-empty-but-unparseable is a refusal, not an empty list.
- **A reader failure must not throw or ask a person.** An unreadable merge request counts as not merged, and the comment says so. Check: the decision for an unreadable blocker names it unreadable and writes no `status::ready` and no `human::question`.
- **The gate sits before the status write and runs across durable steps and sessions.** It must answer with the blocking states instead of throwing, and dedupe against the newest planner note rather than one call. Check: an open-blocker handoff posts one comment and writes no `status::ready`; a fresh session call with the same newest planner note posts no second comment; a changed blocker state posts one updated comment; the all-merged case moves to ready and asks no person.
- **Every role on the edge needs the check, and the console must skip it.** Check: scaffolder, planner and janitor moving a blocked task to ready are refused alike; a blocker-less spec or refactor MR moves unchanged; the operator console path writes ready with an open blocker.
- **The guidance has two mirrored copies.** The layer drift test fails when they differ. Check: the mirror test passes after the guidance change.
- **One header contract, two surfaces.** The relay scan in tasks 2 and 3 reads the same parser. Check: a fixture built from a real task plan header feeds both the planner decision and the relay scan and agrees.

## Dependencies

None. Task 2 builds on this header contract and parser, and task 3 reuses the cross-session comment rule.

## Approach

Put the blocker-list parse/serialize rule and the handoff decision in one place, separate from the status tools, so the planner check and the later relay scan call the same code and a test can drive the decision without a forge. Wire the check into the agent status path on the `draft → ready` edge only, before the label write, and leave the operator path bypassed. Read blocker states through the existing merge request reader seam so tests inject states without a network. The waiting comment must be recognisable from the newest planner note alone, since the task carries no other wait marker. Rejected: parsing the prose `Dependencies` section at handoff time; that is not mechanical and differs per plan.

## Acceptance criteria

- Given a task plan whose header lists a blocker that is open, when any agent role on the `draft → ready` edge (planner, scaffolder or janitor) tries to move it to ready, the merge request stays at `status::draft`, one comment names each unmerged blocker with its state, the comment says the task will be handed off once its blockers merge, and no `human::question` is applied.
- Given a task plan whose blocker is closed without merging, or whose blocker state cannot be read, the same handoff leaves the task at draft and the comment names that blocker's state.
- Given a task plan whose header has `blocked_by` present but unparseable, including a YAML block list, the task stays at draft and the comment reports the list as unreadable rather than handing off.
- Given a task plan whose blockers have all merged, or whose blocker list is absent or empty, an agent move reaches `status::ready` as before and asks no person. A person's console approval moves a task with an open blocker to ready.
- Given a waiting task whose newest planner note already names the same blockers and states, a fresh planner session trying the handoff leaves the task at draft and posts no second comment; when a blocker state changed, one new comment names the new states.
- Given an epic plan with a `Blocked by` cell, when the planner deepens a later task plan, the task header lists the merge requests of the named blocking tasks in the same project; when the epic has no order or a named blocking task has no merge request, the list is empty.
- The header parse and write keep a real task plan's other keys and bytes unchanged, and a fixture from a real task plan header feeds both this decision and the relay contract.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass; report the suite count growth against main.
- Direct cases at the decision seam cover: all merged, one open, one closed without merging, one unreadable, an absent list, an empty list and a present unparseable list including a YAML block list, with the waiting result naming each unmerged blocker and its state.
- Direct cases at the handoff path cover: open blocker writes one comment and no `status::ready`; fresh session with the same newest planner note posts no second comment; changed blocker state posts one updated comment; all merged moves to ready and asks no person; each agent role on the edge is refused alike; the operator console path writes ready with an open blocker; existing handoff and question cases unchanged.
- Header round-trip cases keep numbers and other keys unchanged, and adding or removing `blocked_by` leaves other bytes untouched.
- `git diff main..HEAD -- src/gitlab/status-machine.test.ts` is empty; the status-machine suite stays unchanged.
- The layer mirror test passes after the planner guidance change.

## Open decisions

None.
