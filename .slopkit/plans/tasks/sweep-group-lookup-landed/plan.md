---
title: Land the sweep's group lookup by numeric id — !123 is merged, main still pages by group path
status: "status::draft"
kind: task
spec: guardian-daily-2026-11-03
source_mr_iid: 128
split_from_mr_iid: 128
mr_iid: 129
---
Spec: `.slopkit/specs/guardian-daily-2026-11-03/SPEC.md`, Item 1 (spec MR !128).

**Outcome:** `kit:refresh-webhooks` enumerates the group the way `scripts/cleanup-projects.ts` already does: one `GET /groups/slopkit` for the numeric `id`, then pages of `GET /groups/<id>/projects?per_page=100&page=<n>&include_subgroups=true`. `/groups/slopkit/projects` is never requested. Same projects, same order, same refresh calls.

**Why this task exists when !123 already does.** Task !123 (`sweep-group-lookup-by-id`, from spec !122) merged its plan, but the code never reached `main`: `scripts/reconcile-project-hooks.ts:87-103` still pages `…/groups/${encodeURIComponent(group)}/projects`, so the daily sweep still dies on `list projects: 500` before its first project. The 11-03 spec added the reason the shape works and nothing else. This task is the same change, landed.

**Implementation contract.** Follow `.slopkit/plans/tasks/sweep-group-lookup-by-id/plan.md` as written — resolve first (non-200 → `resolve group ${group}: <status> <body>`), page by numeric id (non-200 keeps the `list projects: <status> <body>` prefix), export `listGroupProjects(group, { fetchImpl?, api?, token? } = {})` in the local injectable style, keep the loop's order and its stop on the first empty page. Start by checking whether !123's branch (`plan/sweep-group-lookup-by-id`) still holds a usable commit; if it does, reuse it rather than rewriting.

## Files

| File | Change |
| --- | --- |
| `scripts/reconcile-project-hooks.ts` | `listGroupProjects` resolves the group, pages by numeric id, is exported and injectable. |
| `scripts/reconcile-project-hooks.test.ts` | `describe("listGroupProjects")` with a stubbed fetch, per the plan's five cases. |

`selectEnrollableProjects`, `refreshHooks`, the `refresh-webhooks group=… projects=<n>/<all>` line, `--dry-run` output, the refuse-partial check, and the `script:` line in `templates/gitlab-ci/agentic.yml` stay untouched.

**Why one task.** One module-private function in one script plus its test; nothing else imports it.

## Acceptance

- The unit tests in the plan pass, plus `npm test`, `npm run lint`, `npm run check:types`.
- Only the two script files change.
- Pre-merge: `--dry-run` prints `refresh-webhooks group=slopkit projects=<n>/<all> dry-run=true` and one `would refresh …` per project.
- Post-merge: the next `KIT_RUN_WEBHOOK_REFRESH=1` schedule exits 0 with one `hook refreshed …` line per project. A green unit run alone does not prove that.

**Not in this task.** Enrolling `slopkit/agency` in protector, and anything that makes the red schedule pass by disabling the job or setting `allow_failure`.
