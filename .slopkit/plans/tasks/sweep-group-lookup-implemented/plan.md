---
title: The nightly webhook sweep resolves the group once, then pages by numeric id — actually implement it
status: "status::deploy-approved"
kind: task
spec: guardian-daily-2026-11-02
source_mr_iid: 123
split_from_mr_iid: 123
mr_iid: 125
---
Spec: `.slopkit/specs/guardian-daily-2026-11-02/SPEC.md`, Item 1 (MR !122). No relay deploy. One script plus its test.

**Outcome (2026-11-04):** the fix reached `main` through MR !129 (`89e7e92`, "fix(sweep): resolve the
group once and page by numeric id"), which a developer session opened from the 11-03 spec. This branch
implements the same behaviour and was reviewed, tested and deploy-approved on its own merits
(`61395de2`); it now takes `main`'s version of both files wholesale rather than landing a second copy.
`main`'s version additionally refuses a resolve body without a numeric `id`, where this one would have
paged `/groups/undefined/projects`. The difference that remains between this branch and `main` is the
plan docs it records — no code.

Merging this MR therefore changes nothing on `main` beyond these docs. It is still worth merging
rather than closing: the reviewed, tested and deploy-approved record belongs next to the plan it
belongs to, and the schedule fix it describes is live.

**Sized tiny: this is one task, no epic, no milestone.**

## Why this exists

MR !120 merged the spec for this fix and nothing else. MR !123 merged the *plan* for this fix and nothing else. `main` at `5522a94` still has the bug:

```text
scripts/reconcile-project-hooks.ts:87  async function listGroupProjects(group: string)
scripts/reconcile-project-hooks.ts:91        `${API}/groups/${encodeURIComponent(group)}/projects` +
```

The 05:04 schedule (pipeline `16542`, job `79334`) dies there with `Error: list projects: 500`. Schedule 12 ("Daily relay webhook refresh", `0 5 * * *`) fires again tonight, so this is live breakage, not a stale observation. **Ship code, not another document.** If the MR diff contains no change under `scripts/`, it does not do the job.

## Outcome

`kit:refresh-webhooks` enumerates the group the way `scripts/cleanup-projects.ts:80-109` already does — resolve once via `GET /groups/:path`, page `GET /groups/<id>/projects?include_subgroups=true` — so the sweep reaches its first project instead of dying on `list projects: 500`. Same projects, same order, same refresh calls.

## Files

| File | Change |
| --- | --- |
| `scripts/reconcile-project-hooks.ts` | `listGroupProjects` gains a group resolve, pages by numeric id, is exported, takes injectable `fetchImpl`/`api`/`token`. |
| `scripts/reconcile-project-hooks.test.ts` | New `describe("listGroupProjects")` with a stubbed fetch. Existing suites untouched. |

Nothing else. `src/gitlab/client.ts`, `selectEnrollableProjects`, `refreshHooks`, `main`'s flow, `templates/gitlab-ci/agentic.yml` and `src/ci/refresh-webhooks-job.test.ts` are not edited.

## Changes

1. `listGroupProjects` resolves the group first: `GET ${api}/groups/${encodeURIComponent(group)}` with the `PRIVATE-TOKEN` header; on non-200 throw `resolve group ${group}: <status> <body>`. Read `{ id: number }` from the body.
2. Pages `…/groups/${group.id}/projects?per_page=100&page=${page}&include_subgroups=true`; non-200 keeps today's `list projects: <status> <body>` prefix, so the error text for the failure mode that is *not* this bug is unchanged.
3. Order preserved: push page rows in order, stop on the first empty page. No short-page break — `cleanup-projects.ts` breaks on `batch.length < 100` too, and copying that here would be a second, silent behavior change.
4. Export with a single options object: `listGroupProjects(group, { fetchImpl?, api?, token? } = {})`, defaulting to the module `fetch`/`API`/`TOKEN`. Do not take a positional `fetchImpl` — `cleanup-projects.ts` threads its injectables as factory *parameters*, and copying that shape here would either append four positional args or force a second overload. One options object, defaults filled by destructuring, no `||` fallbacks: an explicitly passed empty `api` is a caller bug and should not silently become the module value. Keep a local `FetchImpl` type alias next to `EnrollableProject` rather than moving it into `src/`.

   The header stays the string `"PRIVATE-TOKEN"` on both requests. `token` only changes the value, never the header name — the test in case 6 below checks the header, so a typo like `PRIVATE_TOKEN` fails the suite rather than the nightly.
5. `main` changes only in that `listGroupProjects(GROUP)` still type-checks against the new signature. The `refresh-webhooks group=… projects=<n>/<all> dry-run=…` line, `--dry-run` per-project output, and the refuse-partial check stay byte-identical.

### Request sequence after the change

```text
GET ${API}/groups/slopkit                                  → { id: 42 }
GET ${API}/groups/42/projects?per_page=100&page=1&include_subgroups=true
GET ${API}/groups/42/projects?per_page=100&page=2&include_subgroups=true
… until an empty page
```

The one request that must never appear is `GET ${API}/groups/slopkit/projects` — that is the call returning 500 today.

## Risks

- **Wrong id read.** GitLab returns the numeric `id` at the top level; reading `path_with_namespace` or `parent_id` would page the wrong group. The test asserts the page URL carries the resolved id, not merely that a resolve happened.
- **Silent truncation.** A short-page break would drop projects; deliberately not added. Stated so a reviewer does not read the omission as an oversight, and pinned by test case 5 so the omission cannot drift into the code later.
- **Paging without a bound.** The loop ends only on an empty page, so a GitLab that ignores `page` and returns page 1 forever would loop. That is not today's failure mode and the old code had the same shape — left alone rather than widening this task. If it ever happens, the job hangs in CI rather than lying about the result.
- **Token scope.** The fix assumes the schedule job's token can read `/groups/:path`. It can: `cleanup-projects.ts` runs on the same runner group with the same `GITLAB_TOKEN` and its `--dry-run` path resolves the group today. If the resolve is also 403/404, the new `resolve group …` error names that reason instead of hiding it behind `list projects:`.
- **Test-only proof.** The live schedule is the real acceptance and fires once a day. Unit tests are the gate before it; do not claim the fix works from a green unit run alone.

## Tests (`scripts/reconcile-project-hooks.test.ts`)

New `describe("listGroupProjects")`. Stub `fetchImpl` with a `json()` helper and a `calls: string[]`, the shape `cleanup-projects.test.ts` uses; every assertion is against the recorded list of requested URLs, never against the network.

1. **Resolve once, page by id.** `calls` starts `[…/groups/slopkit, …/groups/42/projects?…page=1…]`; the resolve URL appears exactly once and no page URL carries `slopkit`.
2. **Resolve failure is named.** Non-200 on the resolve rejects with `resolve group slopkit: 500 …` and makes no project request.
3. **Page failure keeps its prefix.** Non-200 on a project page rejects with `list projects: 500 …`.
4. **Paging stops on the empty page.** A full (100-row) first page plus an empty second page gives exactly two project requests and that page's rows in order.
5. **Short page does not truncate.** Same shape with a 2-row first page and an empty second page: still two project requests, both rows returned. This is the assertion a `batch.length < 100` break would fail.
6. **Injection is real.** With `{ api, token }` passed, URLs use the custom prefix and both requests carry `PRIVATE-TOKEN: <token>`.

In a shared `afterEach`, assert no recorded URL contains `/groups/slopkit/projects`, so a case that reintroduces the old endpoint fails on its own rather than because case 1 happens to check it.

## Acceptance

- `listGroupProjects` in `scripts/reconcile-project-hooks.ts` requests `/groups/slopkit` once, then pages `/groups/<numeric id>/projects?per_page=100&page=<n>&include_subgroups=true`, and `/groups/slopkit/projects` is never requested.
- `main` still calls `listGroupProjects(GROUP)` and its output line, `--dry-run` output, and refuse-partial check are unchanged.
- New `describe("listGroupProjects")` covers all six cases above; existing suites untouched.
- `npm test`, `npm run lint`, `npm run check:types` pass.
- The diff changes only `scripts/reconcile-project-hooks.ts` and its test; CI job definitions and `src/ci/refresh-webhooks-job.test.ts` untouched.
- Next `KIT_RUN_WEBHOOK_REFRESH=1` schedule on `main` exits 0 and logs `refresh-webhooks group=slopkit projects=<n>/<all>` plus one `hook refreshed …` line per project.

## How to verify

```bash
npm test -- scripts/reconcile-project-hooks.test.ts
npm run lint && npm run check:types
# read-only, needs a token with group read:
GITLAB_TOKEN=… node --experimental-strip-types scripts/reconcile-project-hooks.ts --dry-run
```

The dry run printing `refresh-webhooks group=slopkit projects=<n>/<all> dry-run=true` and one `would refresh …` per project is the pre-merge proof that enumeration completes. The 05:04 schedule is the post-merge one.

## Explicitly not in scope

- Enrolling `slopkit/agency` in protector (the spec's "not in this spec" item). Still a human decision.
- Making the schedule pass by disabling the job, adding `allow_failure`, or widening the `retry:` block. The job must actually enumerate.
