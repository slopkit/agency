---
title: One mirror file owns one merge request, and a push projects only what it changed
status: "status::draft"
kind: task
source_mr_iid: 312
split_from_mr_iid: 312
mr_iid: 321
---
**Outcome:** every push writes a merge request only when the push changed that merge request's single owning mirror file, never from a merged or closed merge request, and a target claimed by two files is reported instead of written; retyping a spec to a task moves the link so one owner per merge request holds from the next edit.

**Spec:** `.slopkit/specs/steward-two-mirrors-one-merge-request/SPEC.md`.

## Problem and evidence

Between 14 and 15 December, six merged merge requests (`!168`, `!245`, `!248`, `!265`, `!288`, `!309`) collected 20 to 40 `changed the description` / `changed title` system notes each, all from the relay's access-token bot, in serial passes seconds apart. `!309` flipped its title three times in seven minutes.

Two causes compound. Each of those six merge requests has two mirror files carrying the same `mr_iid`: the spec brief under `.slopkit/specs/` and the task plan under `.slopkit/plans/tasks/`. The push sync walks every mirror file and writes both bodies to the same merge request, so they overwrite each other on every pass. And the sync runs on every push to every ref, projecting the whole mirror tree instead of the files the push changed, and never checks the merge request's state — so an unrelated branch push rewrites merged merge requests from that branch's stale copy.

## In scope

- A target claimed by two or more mirror files in the pushed tree is not written on that pass, even when the push changed only one of the claiming files. The result names the target and every claiming path, and a duplicate count appears in the push-sync summary line and event detail.
- Only mirror files among the push's changed paths are considered for writes, resolved from the commit range between the ref's previous and new SHA. A push that touches no mirror file makes no merge request write and does not walk the mirror tree.
- When the changed-path range cannot be resolved (new branch with no previous SHA, deleted ref, failed comparison), the sync writes nothing and records the reason.
- Merge requests whose state is not open are never written, and skipped targets are counted.
- Retyping a spec merge request to a task removes the merge request link from the spec brief and keeps it on the task plan; the planner instruction for a retyped task says the plan owns the link and must not claim a merge request another file already owns.
- The six existing spec briefs paired with task plans lose their `mr_iid` line; their task plans keep it. The one-time plan-link backfill refuses to add a second claim to a target already owned elsewhere in the tree and reports the plan instead of linking it.
- The push-sync log line and event detail report `updated=… unchanged=… skipped=… duplicate=… closed=… failed=…`.

## Out of scope

- Owned description blocks, `mr_update_description`, and the session index merge keep their current shape and wording; push sync continues to carry those blocks untouched.
- No renaming or re-titling of existing merge requests, and no removal of historical system notes.
- No change to any other webhook path (dispatch, subscriptions, wake markers) or to status and merge rules.
- No deletion of stale branches or mirror files, and no change to the `.slopkit` layout.
- No one-time rewrite of merged descriptions beyond removing the six duplicate `mr_iid` links.

## Risks and unknowns

**Fail-closed range resolution removes a safety net.** A push whose range cannot be compared now writes nothing, so a genuine mirror edit on a new branch waits for a later push or a manual sync. The check is a push to a branch with no previous SHA recording why nothing was written; the fallback is to record the reason in the summary and event rather than project the whole tree.

**Duplicate detection reads the whole tree, not just changed paths.** If it only looked at changed files, editing one of two claiming files would still write the target and the overwrite cycle would survive partial edits. The check is a test where only one claiming file is among the changed paths and zero writes happen; the fallback is no winner picked by path or walk order.

**The tree stays conflicted if cleanup lands late.** Until the six existing pairs are cleaned, the duplicate rule silences those six targets. The change carries the frontmatter cleanup with the rule, and the live proof checks a push on `main` after both land.

## Dependencies

None. One change ships the rule, its tests, the retype/backfill guard, and the six-brief cleanup together.

## Approach

Group mirror files by their target before any write and read ownership across the full tree at the pushed ref; a multiply-claimed target is skipped and reported. Scope the write set to mirror paths in the commit range between the ref's previous and new SHA, taken from GitLab's compare endpoint rather than the push payload's truncated `commits` array; let an unresolvable range write nothing. The read that already fetches a merge request also checks its state. Retyping moves the `mr_iid` line from the brief to the plan, and the backfill shares the same ownership check. Rejected: picking a winner by path or walk order (an accident of layout that flips on the next file type), and `lock_version` optimistic locking (turns an authoring error into failed writes across the fleet without saying which body is current).

## Acceptance criteria

- When two mirror files in a pushed tree claim the same merge request, a push writes no update for that target and the push-sync result lists the target with both claiming paths; this holds when only one of the two files is in the changed paths.
- An open merge request with one owning file among the changed paths still updates, unchanged.
- A merged or closed merge request is never updated, even with a single owning file.
- A push whose changed paths contain no mirror file performs no merge request update and no mirror-tree walk; a push editing one mirror file updates only that merge request.
- A push whose previous/new SHA range cannot be resolved writes nothing and records the reason in the summary and event.
- After retyping a spec merge request to a task, the spec brief carries no merge request link and the task plan does; the retyped task's planning guidance says the plan owns the link.
- The six existing spec briefs paired with task plans no longer claim their merge request; the task plans still do.
- The link backfill reports, rather than links, a plan whose target merge request is already claimed by another file.
- The push-sync summary line and event detail include `updated=`, `unchanged=`, `skipped=`, `duplicate=`, `closed=`, `failed=`.

## Proof

- The extended push-sync, collection, run-push and relay webhook test suites pass, with cases for two files claiming one iid (including only one changed), a merged target, an open single-file target, a changed-path filter, an unresolved range, and a backfill target already owned elsewhere.
- A live `slopkit/agency` push that touches no mirror file adds no `changed the description` / `changed title` system notes to `!168`, `!245`, `!248`, `!265`, `!288`, or `!309`; a push that edits one mirror file updates that one merge request and none of the six.
- The relay push-sync event and log line from that push show the new buckets, naming the duplicate and closed counts.

## Open decisions

None.
