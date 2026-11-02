---
title: The daily project sweep resolves the group once, then pages by numeric id
status: "status::draft"
kind: task
spec: guardian-daily-2026-11-02
source_mr_iid: 122
split_from_mr_iid: 122
mr_iid: 123
---
Spec: `.slopkit/specs/guardian-daily-2026-11-02/SPEC.md`, Item 1 (spec MR !122). No relay deploy. One script plus its test.

**Outcome:** `kit:refresh-webhooks` enumerates the group the way `scripts/cleanup-projects.ts` already does — resolve once via `GET /groups/:path`, page `GET /groups/<id>/projects?include_subgroups=true` — so the sweep reaches its first project instead of dying on `list projects: 500` (pipeline 16542, job 79334). Same projects, same order, same refresh calls.

**Why one task.** One module-private function (`listGroupProjects`, `scripts/reconcile-project-hooks.ts:87-103`) in one 116-line script plus its 72-line test; nothing else imports it and the CI job definition stays untouched.

## Changes

1. `listGroupProjects` resolves the group first and throws a named `resolve group ${group}: <status> <body>` on non-200.
2. Pages `…/groups/${group.id}/projects?per_page=100&page=${page}&include_subgroups=true`; non-200 keeps today's `list projects: <status> <body>` prefix.
3. Order preserved: push page rows in order, stop on the first empty page. No short-page break (that would be a second behavior change).
4. Export it with the injectable style `cleanup-projects.ts` uses: `listGroupProjects(group, { fetchImpl?, api?, token? } = {})`, defaults to module `fetch`/`API`/`TOKEN`, header `PRIVATE-TOKEN`.
5. Leave `selectEnrollableProjects`, `refreshHooks`, the `refresh-webhooks group=… projects=<n>/<all>` line, `--dry-run` output, the refuse-partial check and the `templates/gitlab-ci/agentic.yml` `script:` line unchanged.
6. `scripts/reconcile-project-hooks.test.ts`: new `describe("listGroupProjects")` with a stubbed fetch — group resolved by encoded path exactly once and pages requested by numeric id (`/groups/slopkit/projects` never requested); non-200 resolve → `resolve group slopkit: …`; non-200 page → `list projects: …`; paging stops on the empty page (two project requests for full+empty). Existing tests unchanged.

## Acceptance

- `npm test`, `npm run lint`, `npm run check:types` pass.
- Only `scripts/reconcile-project-hooks.ts` and its test change; CI job definitions untouched.
- Next `KIT_RUN_WEBHOOK_REFRESH=1` schedule on `main` exits 0 and logs `refresh-webhooks group=slopkit projects=<n>/<all>` plus one `hook refreshed …` line per project.
