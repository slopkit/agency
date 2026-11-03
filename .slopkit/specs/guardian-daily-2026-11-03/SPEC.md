---
title: "guardian 2026-11-03: the daily sweep still cannot enumerate the group"
kind: spec
mr_iid: 128
---
# Guardian review, 2026-11-03

## Layout check first

Does `slopkit/agency` consume protector? It does not. On `origin/main` today there is no
`.protector/` directory, no `.protector/stack.nix`, and no legacy root `protector.stack.nix`
or `protector.expect.nix`. `git ls-tree -r origin/main | grep -i protector` returns three
files, and all three are the `layers/protector` layer that ships the `protector` binary and
skill to the guardian itself. That is a tool, not a stack for this repo.

So the guardian skill's "does not consume protector" branch applies. There is nothing to
migrate, nothing to run `protector sync` on, and no `expect.nix` to rank. No `kit::protector`
layout MR today. Yesterday's spec said enrolling this repo in protector is a human decision,
and I am not raising it again.

## What yesterday left behind

Spec MR !122 merged as `548ffa2` and spawned task !123 (`sweep-group-lookup-by-id`). Its plan
in `.slopkit/plans/tasks/sweep-group-lookup-by-id/plan.md` describes the right change. The
task is tracked. `main` is still broken all the same:

```text
scripts/reconcile-project-hooks.ts:87-103
async function listGroupProjects(group: string) {
  …
      `${API}/groups/${encodeURIComponent(group)}/projects` +
        `?per_page=100&page=${page}&include_subgroups=true`,
```

Same call site, same code the schedule job died on yesterday. The sweep has not reached its
first project yet.

## Item 1: the sweep pages with a group path where GitLab wants a group id

**Where.** `scripts/reconcile-project-hooks.ts:87-103` (`listGroupProjects`).

**Guessed consequence: high.** `kit:refresh-webhooks` refreshes every enrolled project's relay
hook. It fails while building the list, so no hook drift gets corrected, and every project
that relies on that hook keeps drifting.

**Why a spec when !123 already exists.** Yesterday's spec described the symptom and prescribed
the fix. It did not say why the prescription works, and that part decides whether the fix
sticks. `scripts/cleanup-projects.ts:80-109` already does the shape that works: one
`GET /groups/:encoded_path` that returns the numeric `id`, then pages of
`GET /groups/<id>/projects?include_subgroups=true`. Two scripts enumerate the same group
through two endpoints, and only one of them succeeds under the schedule job's token. The
endpoint is the drift. The error message is just where it surfaces.

**Proposed change.** The same change !123 plans, with the reason written down:

- `listGroupProjects` resolves the group first with `GET /groups/${encodeURIComponent(group)}`.
  On non-200 it throws `resolve group ${group}: <status> <body>` instead of folding that
  failure into the page loop.
- Pages with `GET /groups/<numeric id>/projects?per_page=100&page=<n>&include_subgroups=true`.
  On non-200 it keeps today's `list projects: <status> <body>` prefix, so the error text for
  the failures that are not this bug stays the same.
- `selectEnrollableProjects`, `refreshHooks`, the
  `refresh-webhooks group=… projects=<n>/<all> dry-run=…` line, the `--dry-run` per-project
  output, the refuse-partial check, and the `script:` line in
  `templates/gitlab-ci/agentic.yml` all stay as they are. Page order and the stop on the first
  empty page stay as they are.

This is a refactor of how the project list is obtained. The same projects are selected, in the
same order, and refreshed by the same calls.

**Why one item.** There is no protector expect list in this repo, so the only ranked finding
today is the one the schedule keeps proving red.

## Acceptance

- `kit:refresh-webhooks` exits 0 on the next `KIT_RUN_WEBHOOK_REFRESH=1` schedule and logs
  `refresh-webhooks group=slopkit projects=<n>/<all>` followed by one line per refreshed
  project. The request sequence is one `GET /groups/slopkit` and then pages of
  `GET /groups/<id>/projects?…`. `/groups/slopkit/projects` is never requested.
- `npm test`, `npm run lint`, and `npm run check:types` pass.
- Only `scripts/reconcile-project-hooks.ts` and its test change. The CI job definition is
  untouched.
- Testers: check the `kit:refresh-webhooks` job and the `--dry-run` output of the same script
  for regressions. Nothing else imports `listGroupProjects`.

## Not in this spec

- Enrolling `slopkit/agency` in protector. Still a human decision, still not implemented.
- Making the red schedule pipeline pass by disabling the job or setting `allow_failure`.
- Restating !123's plan. The plan is the implementation contract. This spec adds only the
  reason the shape works.
