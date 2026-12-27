---
title: A project shared into the group is skipped and named, not failed on
status: "status::draft"
kind: task
spec: steward-a-shared-project-is-not-a-group-project
source_mr_iid: 415
mr_iid: 415
---

# A project shared into the group is skipped and named, not failed on

**Outcome:** the nightly hook refresh and the delivery report work only on the
group's own projects. A project another namespace shares into the group is named
and skipped instead of failing the sweep or counting as `unread`, while a 403
on a project the group owns still reds the sweep.
**Spec:** `.slopkit/specs/steward-a-shared-project-is-not-a-group-project/SPEC.md`
(the whole document; sized as this one task, so there is no parent epic).

## Problem and evidence

Both nightly jobs read the group's project list without `with_shared=false`.
GitLab's group projects endpoint includes projects shared into the group by
default, so `wsosnowski/life-butler` (id 275, private in another namespace,
shared with `slopkit` at access 40) entered both lists. A group access token is
documented to reach the group's own subgroups and projects only, and listing a
project's hooks needs Maintainer or Owner on that project. The result is two
nightly lines:

- Pipeline `23169`, job `123139` `kit:refresh-webhooks`:
  `hook refresh FAILED project=wsosnowski/life-butler: list hooks: 403`, then
  `refresh-webhooks done updated=102 failed=1`, exit 1. The night before, job
  `119829` was green with `failed=0`.
- Pipeline `23138`, job `122915` `webhook-deliveries`:
  `webhook-deliveries: wsosnowski/life-butler unread hooks: list hooks of 275: 403`
  and `unread=1`, against `unread=0` the night before.

The listing lives in `scripts/reconcile-project-hooks.ts` (the sweep's
`listGroupProjects`, which pins the URL in its test) and in
`scripts/report-webhook-deliveries.ts` (`listProjects`). The sweep also stops
being a signal: a real 403 on a `slopkit/*` project now reads the same as this
one.

## In scope

- One rule over a page of group projects answers which rows are the group's own:
  a row whose namespace is the group's path or a child of it. It returns the
  group's projects and the rows it skipped as shared.
- Both jobs request the group's own projects only (`with_shared=false`) and also
  apply the rule, so the request filter and the namespace check each stand on
  their own.
- The hook refresh names each skipped shared project once and reports the shared
  count in its summary. A project inside the group's own tree whose hook cannot
  be read or written still fails the run, names the project, and exits non-zero.
- The delivery report excludes shared projects from its project reads, does not
  name them `unread` or redrive their events, and carries a shared count beside
  its existing counts. A group project whose hooks or hook history cannot be
  read is still named `unread` and counted.
- No credential changes for either job.

## Out of scope

- Giving either job a credential that reaches a project another namespace shared
  in. The relay's ensure-webhook path already holds that project's hook.
- Moving the shared project into the group or removing its share.
- Cleanup readers of a group listing under `slopkit/dev-agency`.
- Merging the two scripts or changing what each job asks of a group project.
- The other finding from the same night (`!407`'s
  tester stall and the `test-integration-main` timeouts).

## Risks and unknowns

1. **A prefix match can keep a sibling namespace's project.** Comparing with
   `startsWith(group)` alone would accept `slopkit-other/x` for group `slopkit`.
   Check: the rule's test includes a row in a namespace that shares the group's
   name prefix but is not under it, and expects it skipped.
2. **The project-registry backfill follows the sweep's listing.** It imports the
   sweep's listing helper and should keep listing only the group's own projects.
   Check: its suite stays green and its `include_subgroups=true` URL assertion
   still holds with `with_shared=false` added.
3. **The two jobs keep different query filters.** The report also asks for
   `archived=false`. If the rule is shared but each job builds its own URL, a
   later edit can drop `with_shared=false` from one. Check: each job's own
   listing test pins its URL. Fallback: the namespace guard still skips a shared
   row, so a missed parameter costs a read, not a red job.
4. **The report's maintenance-project check reads the same listing.** Filtering
   shared rows cannot drop the maintenance project, which sits in the group.
   Check: the existing maintenance-project cases stay green.

## Dependencies

None.

## Approach

Put the listing rule in one place: a pure function over one page of group
projects and the group's path, returning the group's projects and the shared
rows it skipped. The listing helper both jobs read runs a page through it, so the
sweep, the report, and the backfill that follows the sweep have one answer to
which rows are the group's projects. Each request still asks GitLab for
`with_shared=false`; the namespace check is what keeps a shared row out if the
API carries one anyway.

In the sweep, the group's projects go through the existing enrollable filter as
today, and the skipped shared rows feed the skip lines and the shared count
beside the existing `projects=N/M` summary. Its failure path for a group project
is unchanged.

In the report, the shared rows are removed before any hook read, so no hook
line, unread count, or redrive entry comes from them, and the shared count joins
the summary line. Its existing "exit non-zero only when the group cannot be
listed" rule stays.

Rejected: skipping a project only after a 403. That hides a real 403 on a group
project behind the same word and still makes a request the group's token is not
allowed to make.

## Acceptance criteria

- Given a listing page holding a project in the group, one in a subgroup, one
  shared from a personal namespace, one archived, one in the test namespace, and
  one in a sibling namespace sharing the group's name prefix, when the rule runs
  for the group, then only the group's and subgroup's non-archived projects are
  group projects, and the shared and sibling rows are skipped as shared.
- Given a shared project in the group listing, when the nightly hook refresh
  runs, then it refreshes the group's own projects, names the shared project as
  skipped because it is not a project of the group, counts it in the summary,
  and exits 0.
- Given a project inside the group's tree whose hook read or write answers 403,
  when the hook refresh runs, then it names that project, reports it as failed,
  and exits non-zero, unchanged.
- Given a shared project in the listings, when the delivery report runs, then
  the shared project is not named unread, `unread=0` when the group's own hooks
  are readable, the summary carries a shared count beside the existing counts,
  and the report exits 0.
- Given a group project whose hook history answers 403, when the delivery report
  runs, then the project is named unread and counts as `unread=1`, unchanged.
- Both jobs' listing requests carry `with_shared=false` in their pinned URLs.
- The hook refresh's `--dry-run` lists only the group's projects.

## Proof

- `npx vitest run scripts/reconcile-project-hooks.test.ts scripts/report-webhook-deliveries.test.ts`
  passes, covering the rule's six-row page including the sibling-namespace
  boundary, both pinned listing URLs with `with_shared=false`, the sweep case
  with a shared row (skip line, shared count, exit 0), the sweep's existing
  403-in-group case (`failed=1`, non-zero), the report case with a shared row
  (not unread, shared count, exit 0), and the report's existing unread case
  (`unread=1`, exit 0).
- `npm test`, `npm run lint`, and `npm run check:types` pass.
- After merge, the next nightly `kit:refresh-webhooks` and `webhook-deliveries`
  jobs are green, the report shows `unread=0`, and neither job names
  `wsosnowski/life-butler` in a failed or unread line.

## Open decisions

None.
