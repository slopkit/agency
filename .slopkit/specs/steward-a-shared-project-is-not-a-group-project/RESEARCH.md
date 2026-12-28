# Research notes, 2026-12-27

Sources read directly (primary docs) and what they support in the spec.

## GitLab Groups API — list projects in a group

URL: https://docs.gitlab.com/api/groups/ (fetched `api/groups/index.md`, 2026-12-27)

> `with_shared` | boolean | no | Include projects shared to this group. Default is `true`.
>
> `include_subgroups` | boolean | no | Include projects in subgroups of this group. Default is
> `false`.

Use: the listing both nightly jobs call without `with_shared` therefore carries projects another
namespace has shared into the group. That is why `wsosnowski/life-butler` is in the sweep's list.

## GitLab — access token scopes

URL: https://docs.gitlab.com/security/tokens/access_token_scopes/ (fetched
`security/tokens/access_token_scopes/index.md`, 2026-12-27)

> The token type determines a token's reach:
> - A personal access token can access all groups and projects available to the user.
> - A group access token can access the subgroups and projects in its group.
> - A project access token can access only its project.

Use: a group access token's reach is the group's own subgroups and projects; a project shared in
from another namespace is not in that set, which is the shape of the 403.

## GitLab — bot users for groups (group access tokens)

URL: https://docs.gitlab.com/user/group/settings/group_access_tokens/ (fetched
`user/group/settings/group_access_tokens/index.md`, 2026-12-27)

> When you create a group access token, GitLab creates a bot user and associates it with the token.
> Bot users have the following properties:
> - They are granted permissions that correspond with the role and scope of the associated access
>   token.
> - They are members of the group and inherit membership in subgroups and projects, but cannot be
>   added directly to any other groups or projects.

Use: the bot appears in a shared project's `members/all` at 40 only through the group share; it
cannot be added to the project directly. Membership in the listing is not the same as permission on
the project.

## GitLab — Project webhooks API

URL: https://docs.gitlab.com/api/project_webhooks/ (fetched `api/project_webhooks/index.md`,
2026-12-27)

> - You must be an administrator or have the Maintainer or Owner role for the project.

Use: reading a project's hooks needs Maintainer or Owner on that project, so a 403 here is a
permission answer and not a missing hook.

## GitLab issue 365467

URL: https://gitlab.com/gitlab-org/gitlab/-/issues/365467 (API record fetched 2026-12-27, closed
2022-06-23)

Title: "Group Access Token cannot access project via git+HTTP when added as a member via a project
sharing".

> querying `Project A` via API using the `Group Level Access Token` still works.
> accessing `Project A` via `git+HTTP` using the `Group Level Access Token` fails.

Use: the same edge has existed before — a group access token and a project shared into the group.
The spec does not rely on the bug's state; it relies on the documented scope above and on the 403
the two jobs observed.

## Kubernetes — Owners and Dependents

URL: https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/

> Owner references help different parts of Kubernetes avoid interfering with objects they don't
> control.

Use: a reconciliation loop's reach is the resources it owns. The hook sweep and the delivery report
own the group's own projects; a project shared in belongs to its namespace's owner, and the jobs
should name it as outside their set rather than fail on it.

## Local evidence read

- Pipeline `23169` (`schedule`, 2026-12-27T05:03:34Z, `main`, sha `dacf58fb`): job `123139`
  `kit:refresh-webhooks` failed (207.6 s, 05:05:34Z–05:09:02Z, `allow_failure: false`);
  `123138` `protector:check` success.
  Trace: `refresh-webhooks group=slopkit projects=103/158 dry-run=false` (05:06:26Z);
  `hook refresh FAILED project=wsosnowski/life-butler: list hooks: 403 {"message":"403 Forbidden"}`
  (05:08:58Z); `refresh-webhooks done updated=102 failed=1` (05:08:59Z); `ERROR: Job failed: exit
  status 1`.
- Pipeline `22784` (`schedule`, 2026-12-26T05:03:44Z): job `119829` `kit:refresh-webhooks` success,
  `refresh-webhooks group=slopkit projects=101/151 dry-run=false`, `refresh-webhooks done
  updated=101 failed=0`.
- Pipeline `23138` (`schedule`, 2026-12-27T02:03:13Z), all jobs green: `122913` `stalled-merges`
  (`read=0 approved=0 pages=2 merged-since=9 closed-since=0 lanes=4 lane-findings=3 lane-unjudged=0`;
  lanes `!396 status::ready developer 26h`, `!399 status::documented reviewer 21h`,
  `!397 status::changes-requested developer 17h`; `redrive ... driven=3 skipped=0 escalated=0
  deferred=0 refused=0 already=0`); `122912` `cleanup-projects` (`archived=1 failed=0 skipped=0`,
  `deleted=1 failed=0 skipped=0`); `122915` `webhook-deliveries`
  (`webhook-deliveries: wsosnowski/life-butler unread hooks: list hooks of 275: 403 {"message":"403
  Forbidden"}`; `projects=125 hooks=127 refused=3 in 2 project(s) since=2026-12-26T02:03:34Z
  unread=1`); `122916` `identity-roster` (`findings=0`); `122914` `default-branch`
  (`fleet=11/11`).
- Pipeline `22709` (`schedule`, 2026-12-26T02:04:19Z): job `119310` `webhook-deliveries` success,
  `projects=120 hooks=122 refused=24 in 3 project(s) since=2026-12-25T02:10:18Z unread=0`.
- Project 275 `wsosnowski/life-butler`: `visibility: private`, `shared_with_groups: [{group_id: 365,
  group_full_path: "slopkit", group_access_level: 40}]`, direct members `wsosnowski` (50) only;
  `members/all` lists `group_365_bot_*` bots and every `bot-*` at 40 and `bot-steward` at 20.
  Repository has `.slopkit/config.ts` (five roles, `sync.onPush` / `sync.onWebhook`) and a
  `.gitlab-ci.yml` that includes only `slopkit/push/deploy`, no agency template. Merge request `!2`
  notes: `bot-developer` 12-26 12:16, `wsosnowski` 12:09, `bot-reviewer` 11:47, `bot-documenter`
  11:45, `bot-tester` 11:40, `bot-planner` 11:15; push 2026-12-27T09:21.
- `GET /groups/365/projects?include_subgroups=true&per_page=100` today: 161 projects (1 archived);
  one row outside `slopkit/`: `wsosnowski/life-butler` (275). Applying the sweep's own
  `selectEnrollableProjects` filter today gives 103 projects (102 + life-butler).
- Merged within the hour after the 02:03 redrive: `!399` at 02:06:53Z, `!397` at 02:56:41Z, `!396`
  at 07:40:23Z.
- The stall report run read-only at 12:3x today (bot-steward token, `--no-issue`): `read=1
  approved=1 ... lanes=3 lane-findings=2`, naming `lane !407 status::approved tester 9h` and
  `lane !411 status::in-progress developer 2h`.
- `!407` (id 4929): `kit::refactor`, `status::approved` added 03:10:20Z, mergeable, head pipeline
  `23158` success; six notes total, none by the tester; `agents/tester/kit-mr-4929-tester` 620
  batches, 90 tool calls, 1 submission, 0 errors; last excerpts show e2e files written
  (`console-agent-notes.feature`, `hosted-tenant-invitations.feature`,
  `project-webhook-registration.feature`, `steps/tenants-invite.ts`, `steps/ensure-webhook.ts`) and
  a stop mid-sentence.
- Pipeline `23194` (`push`, 2026-12-27T08:29:26Z): job `123629` `test-integration-main` failed after
  1024 s, `Error: bot-scaffolder on !1 timed out after 900000ms` at step `[7]`; relay state for
  project 1096 holds `dispatch ... action=trigger ... sessionName=agency-1096-1-scaffolder ok=true`
  at 09:44:46Z, 09:44:54Z and 09:54:49Z, and push-sync events only. 14 `test-integration-main`
  failures on `main` since 2026-12-20.