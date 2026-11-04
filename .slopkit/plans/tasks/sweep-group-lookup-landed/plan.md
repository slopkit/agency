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

**Outcome:** `kit:refresh-webhooks` enumerates the group the way `scripts/cleanup-projects.ts`
already does: one `GET /groups/slopkit` for the numeric `id`, then pages of
`GET /groups/<id>/projects?per_page=100&page=<n>&include_subgroups=true`.
`/groups/slopkit/projects` is never requested. Same projects, same order, same refresh calls.

**Why this task exists when !123 already does.** Task !123 (`sweep-group-lookup-by-id`, from spec
!122) merged its plan, but the code never reached `main`: `scripts/reconcile-project-hooks.ts:87-103`
still pages `…/groups/${encodeURIComponent(group)}/projects`, so the daily sweep still dies on
`list projects: 500` before its first project. The 11-03 spec added the reason the shape works and
nothing else. This task is the same change, landed.

**Implementation contract.** Follow `.slopkit/plans/tasks/sweep-group-lookup-by-id/plan.md` as
written — resolve first (non-200 → `resolve group ${group}: <status> <body>`), page by numeric id
(non-200 keeps the `list projects: <status> <body>` prefix), export
`listGroupProjects(group, { fetchImpl?, api?, token? } = {})` in the local injectable style, keep the
loop's order and its stop on the first empty page.

## Why !123's plan merged without its code

Planner read `plan/sweep-group-lookup-by-id` this run: the branch does not exist on `origin` any
more, and no commit anywhere in history touches `scripts/reconcile-project-hooks.ts` after its
creation. So there is nothing to reuse — the Developer implements from the contract in this file.
The lesson for the Developer on this MR is narrow: **the plan file is not the change.** The MR is
done when the two script files differ from `main`, not when the plan text is right.

## Files

| File | Change |
| --- | --- |
| `scripts/reconcile-project-hooks.ts` | `listGroupProjects` resolves the group, pages by numeric id, is exported and injectable. |
| `scripts/reconcile-project-hooks.test.ts` | `describe("listGroupProjects")` with a stubbed fetch, per the five cases below. |

`selectEnrollableProjects`, `refreshHooks`, the `refresh-webhooks group=… projects=<n>/<all>` line,
`--dry-run` output, the refuse-partial check, and the `script:` line in
`templates/gitlab-ci/agentic.yml` stay untouched.

## What actually changes in `scripts/reconcile-project-hooks.ts`

Today, lines 87-103: an unexported `listGroupProjects(group: string)` that builds the page URL
straight from the group *path* and uses the module-level `fetch`/`API`/`TOKEN`. After the change it
is exported and takes an options bag, mirroring `cleanup-projects.ts`:

```ts
type FetchImpl = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

export async function listGroupProjects(
  group: string,
  opts: { fetchImpl?: FetchImpl; api?: string; token?: string } = {},
): Promise<EnrollableProject[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const api = opts.api ?? API;
  const token = opts.token ?? TOKEN;
  const headers = { "PRIVATE-TOKEN": token };

  const groupRes = await fetchImpl(`${api}/groups/${encodeURIComponent(group)}`, { headers });
  if (!groupRes.ok) {
    throw new Error(`resolve group ${group}: ${groupRes.status} ${await groupRes.text()}`);
  }
  const { id } = await groupRes.json() as { id: number };

  const projects: EnrollableProject[] = [];
  for (let page = 1; ; page++) {
    const res = await fetchImpl(
      `${api}/groups/${id}/projects?per_page=100&page=${page}&include_subgroups=true`,
      { headers },
    );
    if (!res.ok) throw new Error(`list projects: ${res.status} ${await res.text()}`);
    const batch = await res.json() as EnrollableProject[];
    if (!batch.length) break;
    projects.push(...batch);
  }
  return projects;
}
```

The `FetchImpl` alias lives next to `EnrollableProject` in this script, not in `src/gitlab/`. The
page loop keeps exactly its current body apart from the base URL — do not add `cleanup-projects.ts`'s
`batch.length < 100` break.

`main` changes only in that `await listGroupProjects(GROUP)` still type-checks against the new
signature and keeps its position before `selectEnrollableProjects(all)`.

### Request sequence after the change

```text
GET ${API}/groups/slopkit                                  → { id: 42 }
GET ${API}/groups/42/projects?per_page=100&page=1&include_subgroups=true
GET ${API}/groups/42/projects?per_page=100&page=2&include_subgroups=true
… until an empty page
```

The one request that must never appear is `GET ${API}/groups/slopkit/projects` — that is the call
returning 500 today.

## Risks

- **Wrong id read from the resolve.** GitLab returns the numeric `id` at the top level; reading
  `path_with_namespace` or a `parent_id` pages the wrong group. The test asserts the page URL carries
  the resolved id, not just that a resolve happened.
- **Silent truncation.** A short-page break would skip projects that `cleanup-projects.ts` also
  skips — that script's bug, not this contract. Out of scope so a reviewer does not read the
  omission as an oversight.
- **Token scope.** The fix assumes the schedule job's token can read `/groups/:path`. It can:
  `cleanup-projects.ts` runs on the same runner group with the same `GITLAB_TOKEN` and resolves the
  group on every run. If the resolve is also 403/404, the new `resolve group …` error names that
  reason instead of hiding it behind `list projects:`.
- **The !123 failure mode.** A green unit run plus a correct plan is what shipped last time with no
  code. The pre-merge `--dry-run` line is the proof that the script, not the plan, changed.

## Tests (`scripts/reconcile-project-hooks.test.ts`)

Add `listGroupProjects` to the existing import. Stub `fetchImpl` with a `vi.fn` returning
`{ ok, status, json, text }` shapes; assert on the requested URLs.

1. Resolve happens once by encoded path, pages carry the numeric id:
   `["…/groups/slopkit", "…/groups/42/projects?…page=1…", "…/groups/42/projects?…page=2…"]`, and no
   requested URL contains `/groups/slopkit/projects`.
2. Non-200 resolve → rejects with `resolve group slopkit: 500 …`; no project request is made.
3. Non-200 project page → rejects with `list projects: 500 …`.
4. Paging stops on the empty page: a full first page plus an empty second page gives exactly two
   project requests and the full page's rows in order.
5. A custom `api` and `token` are honoured (URL prefix and `PRIVATE-TOKEN` header), so the injection
   really replaces the module defaults.

Cases 2–5 exist because this MR is a second attempt: the tests are what make the change visible in
diff review, not just the script edit.

## Acceptance

- `npm test`, `npm run lint`, `npm run check:types` pass.
- Only `scripts/reconcile-project-hooks.ts` and `scripts/reconcile-project-hooks.test.ts` change. CI
  job definitions untouched.
- Pre-merge: `--dry-run` prints `refresh-webhooks group=slopkit projects=<n>/<all> dry-run=true` and
  one `would refresh …` line per project.
- Post-merge: the next `KIT_RUN_WEBHOOK_REFRESH=1` schedule exits 0 and logs one
  `hook refreshed …` line per project. A green unit run alone does not prove that.

## How to verify

```bash
npm test -- scripts/reconcile-project-hooks.test.ts
npm run lint && npm run check:types
# optional, read-only, needs a token with group read:
GITLAB_TOKEN=… node --experimental-strip-types scripts/reconcile-project-hooks.ts --dry-run
```

The dry run, not the paste, is the pre-merge proof: if it prints the `refresh-webhooks group=slopkit
projects=<n>/<all> dry-run=true` summary, enumeration completed, which the current code cannot do.

**Not in this task.** Enrolling `slopkit/agency` in protector, and anything that makes the red
schedule pass by disabling the job or setting `allow_failure`.
