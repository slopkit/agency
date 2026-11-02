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

## Files

| File | Change |
| --- | --- |
| `scripts/reconcile-project-hooks.ts` | `listGroupProjects` gains a group resolve, pages by numeric id, is exported, and takes injectable `fetchImpl`/`api`/`token`. |
| `scripts/reconcile-project-hooks.test.ts` | New `describe("listGroupProjects")` with a stubbed fetch. Existing suites untouched. |

Nothing else. `src/gitlab/client.ts`, `selectEnrollableProjects`, `refreshHooks`, `main`, and `templates/gitlab-ci/agentic.yml` are not edited.

## Changes

1. `listGroupProjects` resolves the group first: `GET ${api}/groups/${encodeURIComponent(group)}` with the `PRIVATE-TOKEN` header, and on non-200 throws `resolve group ${group}: <status> <body>`. Read `{ id: number }` from the body.
2. Pages `…/groups/${group.id}/projects?per_page=100&page=${page}&include_subgroups=true`; non-200 keeps today's `list projects: <status> <body>` prefix, so the job's error text is unchanged for the failure mode that is *not* the bug.
3. Order preserved: push page rows in order, stop on the first empty page. No short-page break — `cleanup-projects.ts` also breaks on `batch.length < 100`, and copying that would be a second behavior change (a short non-final page would silently truncate the sweep). Keep the loop as-is apart from the base URL.
4. Export it with the injectable style `cleanup-projects.ts` uses: `listGroupProjects(group, { fetchImpl?, api?, token? } = {})`, defaults to module `fetch`/`API`/`TOKEN`, header `PRIVATE-TOKEN`. Keep the export style local to this script (a `FetchImpl` type alias next to `EnrollableProject`) rather than moving the type into `src/` — one task, one script.
5. Leave `selectEnrollableProjects`, `refreshHooks`, the `refresh-webhooks group=… projects=<n>/<all>` line, `--dry-run` output, the refuse-partial check and the `templates/gitlab-ci/agentic.yml` `script:` line unchanged. `main` changes only in that its `listGroupProjects(GROUP)` call still type-checks against the new signature.

### Request sequence after the change

```text
GET ${API}/groups/slopkit                                  → { id: 42 }
GET ${API}/groups/42/projects?per_page=100&page=1&include_subgroups=true
GET ${API}/groups/42/projects?per_page=100&page=2&include_subgroups=true
… until an empty page
```

The one request that must never appear is `GET ${API}/groups/slopkit/projects` — that is the call returning 500 today.

## Risks

- **Wrong id read from the resolve.** GitLab returns the numeric `id` at the top level; reading `path_with_namespace` or a `parent_id` would page the wrong group. The test asserts the page URL carries the resolved id, not just that a resolve happened.
- **Silent truncation.** A short-page break would make the sweep skip projects that `cleanup-projects.ts` also skips — but that is that script's bug, not this one's contract. Stated as out of scope so a reviewer does not read the omission as an oversight.
- **Token scope.** The fix assumes the schedule job's token can read `/groups/:path`. It can: `cleanup-projects.ts` runs on the same runner group with the same `GITLAB_TOKEN` and its `--dry-run` path resolves the group today. If the resolve is also 403/404, the new `resolve group …` error names that reason instead of hiding it behind `list projects:`.
- **Test-only proof.** The live schedule is the real acceptance and only fires daily. The unit tests are the gate before that; do not claim the fix works from a green unit run alone.

## Tests (`scripts/reconcile-project-hooks.test.ts`)

Stub `fetchImpl` with a `vi.fn` returning `{ ok, status, json, text }` shapes; assert on the requested URLs.

1. Resolve happens once by encoded path, pages carry the numeric id: `["…/groups/slopkit", "…/groups/42/projects?…page=1…", …]`, and no requested URL contains `/groups/slopkit/projects`.
2. Non-200 resolve → rejects with `resolve group slopkit: 500 …`; no project request is made.
3. Non-200 project page → rejects with `list projects: 500 …`.
4. Paging stops on the empty page: a full first page plus an empty second page gives exactly two project requests and the full page's rows in order.
5. A custom `api` and `token` are honoured (URL prefix and `PRIVATE-TOKEN` header), so the injection actually replaces the module defaults.

## Acceptance

- `npm test`, `npm run lint`, `npm run check:types` pass.
- Only `scripts/reconcile-project-hooks.ts` and its test change; CI job definitions untouched.
- Next `KIT_RUN_WEBHOOK_REFRESH=1` schedule on `main` exits 0 and logs `refresh-webhooks group=slopkit projects=<n>/<all>` plus one `hook refreshed …` line per project.

## How to verify

```bash
npm test -- scripts/reconcile-project-hooks.test.ts
npm run lint && npm run check:types
# optional, read-only, needs a token with group read:
GITLAB_TOKEN=… node --experimental-strip-types scripts/reconcile-project-hooks.ts --dry-run
```

The dry run prints the `refresh-webhooks group=slopkit projects=<n>/<all> dry-run=true` line and one `would refresh …` per project without touching a hook — that is the pre-merge proof that enumeration now completes, and the daily schedule is the post-merge one.
