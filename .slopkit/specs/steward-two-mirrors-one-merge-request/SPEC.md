---
title: Two mirror files for one merge request overwrite each other on every push
kind: spec
mr_iid: 312
---
# Two mirror files for one merge request overwrite each other on every push

Steward review, 2026-12-16 (pipeline `20596`, scheduled 02:03:16Z, sha `c861cd2a`). Tonight's
`stalled-merges` and `cleanup-projects` jobs read first, then seven days of sessions, merges and
pipelines, every open `kit::*` merge request, and the note history of the merge requests the
push sync wrote.

## Problem Statement

Every push to `slopkit/agency` rewrites the description and title of merge requests nobody touched.
On 15 December between 02:13 and 09:05 UTC six merge requests collected system notes from one
access-token bot (`group_365_bot_adc854572d23727bcd9cc265ef512615`): `!168`, `!245`, `!248`, `!265`,
`!288` and `!309`. In the ~24 hours before this run `!168`, `!245`, `!248`, `!265` and `!288` each
carried 20 to 22 `changed the description` or `changed title` notes, and `!309` carried 40. All six
are merged, and all six keep changing. One pass over the six on 15 December reads as a serial walk:
`!288` at 02:31:39, `!265` at 02:31:43, `!248` at 02:31:46, `!245` at 02:31:50, `!168` at 02:32:14,
`!309` at 02:31:36 on the previous pass. `!309` also flipped title three times inside seven minutes:
from "A dry-run budget sized from a warm store kills the cold build its gate needs" to "The
dry-run build budget covers a cold store" at 02:26:22, back to the first at 02:31:36, and to the
second again at 02:33:43.

Two defects compound.

**One merge request, two mirror files.** Each of those six merge requests has two files in
`.slopkit/` that both carry the same `mr_iid`. They are the spec brief and the task plan of a spec
that was retyped to a task in place (`mr_retype` keeps the merge request), or split where the spec
brief kept its link:

| MR | spec brief | task plan |
|---|---|---|
| `!168` | `.slopkit/specs/steward-the-relay-that-acts-unasked/SPEC.md` | `.slopkit/plans/tasks/steward-the-relay-that-acts-unasked/plan.md` |
| `!245` | `.slopkit/specs/steward-a-red-pipeline-in-the-starting-state/SPEC.md` | `.slopkit/plans/tasks/steward-a-red-pipeline-in-the-starting-state/plan.md` |
| `!248` | `.slopkit/specs/steward-a-publish-that-holds-the-merge-queue/SPEC.md` | `.slopkit/plans/tasks/steward-a-publish-that-holds-the-merge-queue/plan.md` |
| `!265` | `.slopkit/specs/steward-a-preview-that-never-serves/SPEC.md` | `.slopkit/plans/tasks/steward-a-preview-that-never-serves/plan.md` |
| `!288` | `.slopkit/specs/steward-a-merge-count-that-counts-writes/SPEC.md` | `.slopkit/plans/tasks/merge-and-close-counts-count-events/plan.md` |
| `!309` | `.slopkit/specs/steward-a-dry-run-budget-sized-for-a-warm-store/SPEC.md` | `.slopkit/plans/tasks/steward-a-dry-run-budget-sized-for-a-warm-store/plan.md` |

Those six are exactly the merge requests receiving the repeated notes; the other 124 mirrored
files each name one merge request and none of them appears in the wave. The push sync in
[the apply-push module](../../../src/sync/apply-push.ts) walks the whole mirror tree in path order,
reads each target MR and writes its body and title when the remote differs. For a pair like this
the spec body and the task-plan body differ, so one pass writes the spec body, the next file's
write replaces it with the plan body, and the cycle restarts on the following push.

**A push projects the whole tree of its ref, not the files it changed.** The relay runs
[the push sync](../../../relay/env-deps.ts) for every push event on every ref; GitLab's webhook
documentation says push events fire for pushes to the repository except tags, on any branch. The
sync then walks `.slopkit/specs` and `.slopkit/plans` at the pushed SHA and upserts every file
that carries `mr_iid`. It does not filter by the paths the push changed, and it does not skip
merged or closed merge requests. A push to an unrelated branch therefore writes dozens of merge
requests from that branch's older copy of the tree; a branch that still holds the old title resets
that title on a merged merge request, which is the `!309` flip above. A human who edits text above
or below the owned blocks also loses that text on the next unrelated push.

GitLab records a system note when a title or description changes, so each write lands in the merge
request's history as noise. The description a reader sees depends on which ref pushed last, and
the stale spec body and the current plan body take turns. The planning tools and the reviewer read
that description.

## Solution

A merge request has one mirror file that owns its description and title. A push projects only the
mirror files the push changed, and it never writes to a merged or closed merge request. When a tree
holds two files claiming the same merge request, the sync writes neither and names both paths, so
the conflict is visible where the tree is edited instead of as a changing description. Retyping a
spec to a task moves the merge request link to the task plan and removes it from the spec brief,
so a tree starts with one owner.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one rule inside the existing push sync and its tests, plus a one-time frontmatter
  cleanup of the six existing spec briefs; no new module, no new relay route, no new secret.

## User Stories

1. As a reviewer opening a merged merge request, I want its description to be what its last author
   wrote, so I can read the decision without sorting a spec body from a plan body.
2. As the steward reading a merge request's notes, I want unrelated pushes to leave no system notes
   on it, so the audit trail reflects edits to that merge request only.
3. As a planner retyping a spec to a task, I want one file to own the merge request link, so the
   two mirrors cannot overwrite each other.
4. As a person editing text in a merge request description, I want an unrelated push to keep my
   text.

## Implementation Decisions

- **One owner per target.** The push sync groups mirror files by their target (`mr_iid` or
  `gitlab_iid`) before writing. A target claimed by more than one file is skipped for that pass,
  and the result records the target and every claiming path. Ownership is read from every mirror
  file in the tree at the pushed ref, not only from the changed paths: editing one of two claiming
  files must still write nothing until the conflict is resolved. No rule picks a winner by path or
  walk order. The push-sync summary line gains a `duplicate=` count and the push-sync event carries
  the same number.
- **Only what the push changed.** A write is considered only for mirror files among the paths the
  push changed, taken from the commit range between the ref's previous and new SHA — not the push
  payload's `commits` array, which GitLab truncates at 20 commits. Reading that range needs a
  compare read the relay does not make today. A push that touches no mirror file makes no merge
  request write (and no mirror-tree walk). When the range cannot be resolved — a new branch with
  no previous SHA, a deleted ref, or a failed comparison — the sync writes nothing and records
  why, instead of falling back to projecting the whole tree.
- **Never a merged or closed merge request.** The read before the write already fetches the merge
  request; it also checks its state and skips anything not open. Merged descriptions are history,
  not a projection target. Skipped targets are counted in the summary line (`closed=`) and the
  push-sync event.
- **Retyping moves the link.** When a spec merge request is retyped to a task, the spec brief drops
  its `mr_iid` and the task plan carries it; the brief keeps its slug and kind. The planner
  instruction for a retyped task says the plan owns the merge request link and must not name a
  merge request another file in the tree already claims. The six existing pairs in the table lose
  the `mr_iid` line from the spec brief in the same change; the task plans keep it. The one-time
  backfill that links existing plans refuses to add a second claim to a target already owned
  elsewhere in the tree.
- **The summary names the new buckets.** The push-sync log line and event detail report
  `updated=… unchanged=… skipped=… duplicate=… closed=… failed=…` so a quiet pass, a duplicated
  target and a merged target are distinguishable without reading GitLab.

## Testing Decisions

- The push-sync tests already drive the real apply function against a fake GitLab client; extend
  them there. Two files claiming one iid produce zero update calls and name both paths in the
  result, including when only one of them is among the changed paths; a merged merge request with
  one file produces zero update calls; an open merge request with one file still updates.
- Collection gets a changed-path filter case, and the run-push test carries a push range that
  excludes an unchanged mirrored file. The collection tests and the relay's webhook tests are the
  existing seams for the ref filter and for carrying the previous SHA through the push handler;
  follow the fake-client style they already use.
- The link backfill guard gets a case where a target is already owned by another file: the plan is
  reported, not linked.
- Live proof on `slopkit/agency`: after the change lands and the six spec briefs are cleaned, a
  push that touches no mirror file leaves no new system notes on the six merge requests, and a push
  that edits one mirror file writes one merge request and none of the others. Today the same six
  collect 20 to 40 notes a day.

## Out of Scope

- No change to the owned description blocks, `mr_update_description`, or the session index merge;
  push sync keeps carrying those blocks untouched.
- No renaming or re-titling of existing merge requests, and no removal of historical system notes.
- No change to any other webhook path (dispatch, subscriptions, wake markers) or to the status and
  merge rules.
- No deletion of stale branches or mirror files, and no change to the `.slopkit` layout.
- No one-time rewrite of merged descriptions beyond removing the duplicate `mr_iid` links.

## Further Notes

- Letting the plan file win when two files collide was rejected. The walk order is an accident of
  the directory layout, the spec brief would still claim the same merge request, and the next file
  type or ordering change would flip the winner again.
- Using GitLab's `lock_version` on description writes was considered. It would turn a duplicate
  conflict into failed writes across the fleet and still leave the two files disagreeing about
  which body is current. The conflict is an authoring error to report once, not a race to retry.
- The push-sync change and the frontmatter cleanup belong in one change: until the six existing
  pairs are cleaned, any push still trips the duplicate rule, and a duplicate that only appears in
  the relay log while the tree keeps two owners would be easy to ignore.
