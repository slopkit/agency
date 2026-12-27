---
title: A project shared into the group is not one of the group's projects
kind: spec
mr_iid: 415
---
# A project shared into the group is not one of the group's projects

Steward review, 2026-12-27 (pipeline `23352`, scheduled 11:07:58Z, sha `abd459ed`). The 02:03
maintenance run `23138` was read first: `stalled-merges` (`122913`) found three lanes and drove all
three, and `cleanup-projects` (`122912`) archived and deleted one test project. The 05:03 run
`23169` was the one red job of the night. Jobs are at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

## Problem Statement

The nightly hook refresh failed for the first time in weeks, and the only thing wrong was the group
listing it reads:

```text
2026-12-27T05:06:26Z  refresh-webhooks group=slopkit projects=103/158 dry-run=false
2026-12-27T05:08:58Z  hook refresh FAILED project=wsosnowski/life-butler: list hooks: 403 {"message":"403 Forbidden"}
2026-12-27T05:08:59Z  refresh-webhooks done updated=102 failed=1
2026-12-27T05:09:01Z  ERROR: Job failed: exit status 1
```

That is job `123139`, `kit:refresh-webhooks` in the 05:03 schedule pipeline `23169`, 207.6 s,
failed at `allow_failure: false`. The night before it was green: job `119829`, `projects=101/151`,
`updated=101 failed=0`.

The project in that line, `wsosnowski/life-butler` (id 275), is private and sits in the `wsosnowski`
namespace. It is shared with the `slopkit` group (365) at access level 40; its only direct member
is its owner, and every `bot-*` user and group token bot appears in `members/all` at 40 through
that share. It is a real SlopKit Agency child: `.slopkit/config.ts` in it enables the five roles
and `sync.onPush` / `sync.onWebhook`, and its merge request `!2` carries bot-planner, bot-developer,
bot-reviewer, bot-tester and bot-documenter notes on 12-26 between 11:15 and 12:16, with a push at
2026-12-27T09:21. Its own `.gitlab-ci.yml` does not include the agency template.

So a project the group's owner shared in after the 12-26 05:03 run is now in the group's project
listing, and the group's credential cannot manage it. The same 403 lands in the nightly report:

```text
2026-12-27T02:06:06Z  webhook-deliveries: wsosnowski/life-butler unread hooks: list hooks of 275: 403 {"message":"403 Forbidden"}
2026-12-27T02:06:13Z  webhook-deliveries: projects=125 hooks=127 refused=3 in 2 project(s) since=2026-12-26T02:03:34Z unread=1
```

Job `122915` in `23138` (`unread=1`, against `unread=0` in the night before, job `119310`). Both
jobs build their project list from the group endpoint and nothing else:

- [`scripts/reconcile-project-hooks.ts`](../../../scripts/reconcile-project-hooks.ts) asks
  `/groups/<id>/projects?per_page=100&include_subgroups=true` and describes an enrolled project as
  "a real project in the SlopKit group wired to the relay".
- [`scripts/report-webhook-deliveries.ts`](../../../scripts/report-webhook-deliveries.ts) asks
  `/groups/<group>/projects?include_subgroups=true&archived=false&per_page=100`.
- [`scripts/reconcile-project-hooks.test.ts`](../../../scripts/reconcile-project-hooks.test.ts)
  pins that URL shape.

GitLab's group projects endpoint includes projects shared to the group unless told otherwise:
"`with_shared` | boolean | no | Include projects shared to this group. Default is `true`."
([Groups API](https://docs.gitlab.com/api/groups/)). And a group credential is documented for the
group's own tree, not for what another namespace shares into it: "A group access token can access
the subgroups and projects in its group."
([Access token scopes](https://docs.gitlab.com/security/tokens/access_token_scopes/)). Listing hooks
on a project needs the Maintainer or Owner role on that project
([Project webhooks API](https://docs.gitlab.com/api/project_webhooks/)); the report's job asks with
`GITLAB_TOKEN="$GITLAB_GROUP_ACCESS_TOKEN"` and still gets 403. A GitLab issue describes the same
edge, a group access token failing on a project it reaches only through a share
([gitlab#365467](https://gitlab.com/gitlab-org/gitlab/-/issues/365467)).

The cost is two nightly lines that will repeat every night until someone removes the share or
changes the listing: a red pipeline at 05:03, and a delivery report that counts a hook as unread
that no credential in these jobs is allowed to read. The sweep also stops "looking for failures"
being a signal: from tomorrow a real 403 on a `slopkit/*` project would sit in the same red job as
this one.

## Solution

The hook refresh and the delivery report work on the group's own projects — the set a group
credential is documented to reach. A project another namespace shares into the group is named once
in each job's own lines and skipped, so the 05:03 sweep is green again on its 102 real projects, the
delivery report's `unread` count is zero when the group's own hooks are readable, and a 403 on a
project the group does own still reds the sweep and is still named.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one rule about what counts as a group project, two callers of the listing that already
  exist, one URL parameter and one filter. No new job, credential, secret, label or status.

## User Stories

1. As a maintainer reading the 05:03 pipeline, I want a project that another namespace shares into
   the group not to red the hook sweep, so a red `kit:refresh-webhooks` means a hook the group
   should manage could not be refreshed.
2. As the steward reading the delivery report, I want a project the group's credential cannot read
   to be named as outside the group, not counted as `unread`, so `unread=0` is a statement about the
   group's own hooks.
3. As the owner of a project shared into the group, I want the nightly jobs to say they left it
   alone, so its hook refresh is something I can look up rather than something I have to infer from
   someone else's red job.

## Implementation Decisions

- One rule answers "which of these listing rows are the group's own projects": a row is the group's
  when its namespace is the group's path or a child of it. The listing asks the API for the group's
  own projects only (`with_shared=false`), and the rule also drops a row whose namespace does not sit
  under the group, so a host or API change cannot put a foreign project back in. The rule returns two
  lists: the projects to work on, and the projects the listing carried that were skipped as shared.
- The hook sweep and the delivery report both read the group listing through that one rule; there is
  one answer to "what is a group project" rather than one per job. The project-registry backfill
  already reads the sweep's listing and follows it.
- The hook sweep's summary line names the skip count and one line names each skipped project, e.g.
  `refresh-webhooks group=slopkit projects=102/158 shared=1 skipped` and
  `skip shared project=wsosnowski/life-butler (not a project of group slopkit)`. The sweep still
  fails, names the project and exits non-zero when a project inside the group's own tree cannot have
  its hook read or written; that behaviour is unchanged.
- The delivery report applies the same rule: a shared project is not counted as `unread` and does not
  appear as an unread hook, and the summary line carries a shared count beside the existing counts. A
  project inside the group's tree whose hook history cannot be read is still named `unread`, as it is
  today. Both jobs stay green as they are today: the sweep reds only on its own projects' failures,
  and the report only reds when it cannot list the group at all.
- No credential changes: the sweep and the report keep the group's own tokens. Widening a group
  credential to reach a project another namespace shared in is not something a token scope grants
  (the group access token reaches "the subgroups and projects in its group"), and the relay already
  has an ensure-webhook path on every event it delivers with its own token — the token that
  dispatched the five roles on that project's `!2` — which upserts the same event set for a project
  whose events reach it.
- The cleanup readers of a group listing (`slopkit/dev-agency`) are not part of this change; if one
  of them meets a shared project, the same rule applies then.
- `with_shared=false` is the request's own filter, and the namespace check is the second guard; a
  test that feeds a shared row into the rule pins the second guard independently of the URL.

## Testing Decisions

- The rule is a pure function over one page of group projects, returning the group's projects and
  the skipped shared ones; it is tested on a page holding a project in the group, one in a
  subgroup, one shared from a personal namespace, one archived, and one in the test namespace the
  sweep already excludes. One concrete example: a row `wsosnowski/life-butler` with namespace
  `wsosnowski` while the group is `slopkit` is skipped, not refreshed.
- The listing's URL is pinned where it is pinned today: the existing sweep listing test asserts the
  request, and it changes to the URL with `with_shared=false`. The delivery report gets the same
  assertion for its listing.
- Each job gets one behavioural case on recorded pages: with a shared project in the page, the sweep
  reports it skipped, refreshes the group's own projects and succeeds; the report does not count it
  as unread, and still counts an in-group project whose hooks answer 403 as unread. The sweep's
  existing case for a 403 on an in-group project stays red and keeps its `failed=1` line.
- Prior art is the two scripts' existing suites, which read recorded page JSON without GitLab or a
  network: `scripts/reconcile-project-hooks.test.ts` and `scripts/report-webhook-deliveries.test.ts`.

## Out of Scope

- `!407`: a `kit::refactor` at `status::approved` since 03:10:20Z, mergeable with a green head
  pipeline `23158`, whose tester session (`agents/tester/kit-mr-4929-tester`, 620 batches, 90 tool
  calls, one submission) wrote five e2e files and stopped mid-sentence without pushing, commenting
  or moving the label. The stall report run locally at 12:3x names `lane !407 status::approved
  tester 9h`, so the 02:03 run drives it tomorrow. Its own finding.
- `test-integration-main` again on `main`: pipeline `23194` failed at 09:57, job `123629` after
  900 s at step `[7] Waiting for bot-scaffolder on the draft spec`; the relay state holds three
  accepted dispatches (`ok:true`, `action=trigger`) for `agency-1096-1-scaffolder` at 09:44:46,
  09:44:54 and 09:54:49 and no session work. Fourteen failures on `main` in the seven days. Its own
  finding.
- Making the shared project's hook refreshable from the group's CI, or adding a credential for it.
  The relay's ensure-webhook path is the one that holds hooks for projects whose events reach it.
- Moving `wsosnowski/life-butler` into the slopkit group, or removing the share.
- The retired indexer and documenter daily lanes, and their open question.
- The duplicate listing inside the delivery report; the two jobs keep their own scripts and share
  the rule.

## Further Notes

- Rejected alternative: give the refresh sweep a token that can reach the shared project (for
  example the relay's own PAT). Rejected because the group's credential is the subject of both jobs,
  because the relay already keeps that hook current, and because the mismatch is between the
  listing and the token's documented scope, not between two tokens.
- Rejected alternative: skip the shared project on a 403 only. That would keep both jobs green but
  would name the skip only after a call the token is not allowed to make, and would still hide a
  real 403 behind the same word.
- The other reader of the same listing, the delivery report, differs from the sweep in what it asks
  of an in-group project (hook events) — the rule about *which* projects is the shared part, not
  what each job does with them.
- The 02:03 run `23138` was green on every job: `stalled-merges` (`122913`) `read=0 approved=0
  pages=2 merged-since=9 closed-since=0 lanes=4 lane-findings=3 lane-unjudged=0` naming
  `!396 status::ready developer 26h`, `!399 status::documented reviewer 21h`,
  `!397 status::changes-requested developer 17h`, and `redrive ... driven=3 skipped=0 escalated=0
  deferred=0 refused=0 already=0`; all three moved within the hour (`!399` merged 02:06, `!397` at
  02:56, `!396` at 07:40). `cleanup-projects` (`122912`) `archived=1 failed=0 skipped=0`,
  `deleted=1 failed=0 skipped=0`; `identity-roster` `findings=0`; `default-branch` `fleet=11/11`.
- The 05:03 run `23169` had one other job, `protector:check` (`123138`), green.
