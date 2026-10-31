---
title: stalled-merges reads approved MRs at GitLab and refuses to close on a short read
status: "status::draft"
kind: task
parent: checks-that-read-back-what-they-claim
spec: steward-green-nightly-that-fails
source_mr_iid: 105
split_from_mr_iid: 105
mr_iid: 109
---
Spec: `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` items 1 and 2 (spec MR !99). Epic: `.slopkit/plans/epics/checks-that-read-back-what-they-claim/plan.md`, Task A. No relay deploy. This task touches `scripts/report-stalled-merges.ts`, `src/gitlab/client.ts`, `src/integration/stall-issue.ts`, their two test files, and one `needs` entry in `.gitlab-ci.yml`.

**Outcome:** the nightly stall report asks GitLab for approved MRs with the filter GitLab applies server-side, prints what it read, and keeps the stall tracker open when a scan comes back smaller than the last recorded read. The main pipeline can no longer reach the integration stage without a test stage.

**Why this and not something larger.** The 2026-10-31 02:03 run (`job 78224`) printed `15 open, 0 approved` and closed issue `#4` while two approved MRs were open. Both halves of that sentence are wrong in the same way: a read that could not see reported itself as a read that found nothing.

## A1. The stall read asks GitLab, and says what it read

`scripts/report-stalled-merges.ts` lists every open MR (`listOpenMergeRequests()`, first page, default page size) and filters `labels` in memory. Labels are state at read time, so that filter answers a different question than "which MRs carry `status::approved` now".

**`src/gitlab/client.ts`**, new method beside `listOpenMergeRequests` (`:486-516`):

```ts
async listMergeRequestsByLabels(
  labels: readonly string[],
): Promise<{ mrs: GitLabMr[]; pages: number }>
```

- Empty `labels` returns `{ mrs: [], pages: 0 }` with no request, the same guard `listOpenIssuesByLabels` has at `:340`.
- Query: `state=opened`, `per_page=100`, `page=<n>`, `with_merge_status_recheck=true`, and `labels=<one encoded name>` — **one request per label**, results merged by iid and de-duplicated. The test pins that each request carries exactly one name and that `pages` counts every page across every label.
- **Correction, measured 2026-10-31.** This line originally read "joined with a comma … commit to `labels=status%3A%3Aapproved%2Cstatus%3A%3Adeploy-approved`", on the belief that GitLab ANDs the names in that parameter. On the live host it does not for same-scope names: `status::approved` returns the open approved MR, `status::deploy-approved` returns none, and the two joined return none — as does `status::approved,status::approved`. Cross-scope pairs do AND. Joining would have reproduced the exact bug this task fixes. The test now pins one encoded name per request.
- Same paging loop over `x-next-page`, same non-OK throw (`list MRs by labels: <status> <body>`), same `labels: mr.labels ?? []` normalisation. No `with_labels_details`: callers filter on names.
- Returns the page count, not just the rows. This is where `pages` comes from: one request loop, one extra field.

**`scripts/report-stalled-merges.ts`** (`main`, the block that begins `const open = await client.listOpenMergeRequests()`):

- `const { mrs, pages } = await client.listMergeRequestsByLabels(APPROVAL_LABELS);`
- Keep the `WORK_LABELS` predicate. It filters on label semantics, not on a read of mutable state, so it belongs in the script.
- Print one line before the per-candidate loop:
  `report-stalled-merges: read=<mrs.length> approved=<candidates.length> pages=<pages>`.
  It replaces the old `<n> open, <c> approved` line. The old "open" count came from the unfiltered list, so keeping it would mean a second request or two counts nobody can compare.
- The existing `!${mr.iid}: label events unreadable` and `pipelines unreadable` lines stay as they are.

**`src/gitlab/client.test.ts`** (new `describe`, style of `listOpenMergeRequests` at `:111`):

1. Two pages, `x-next-page` set on the first response: both batches come back, `pages === 2`, and every request URL contains `labels=status%3A%3Aapproved%2Cstatus%3A%3Adeploy-approved`.
2. A `403` response rejects with `list MRs by labels: 403`.
3. Empty label list sends no request (assert the stub was never called) and returns `pages: 0`.

## A2. A shrinking read is a failure, not a fix

`syncStallIssue` closes on `stalled.length === 0` (`src/integration/stall-issue.ts:147-156`). One truncated page closes the only tracker the group has, and posts nothing.

**Marker.** Beside `<!-- stalls:<key> -->` the description carries the size of the scan that wrote it, in an HTML comment on its own line:

```
<!-- scanned:38 at:2026-10-29T02:03:39Z -->
```

- Pure helper `recordedScan(description)` next to `issueAlreadyRecords` (`:74-81`): regex `/<!-- scanned:(\d+) at:([^\s]+) -->/`, returns `{ scanned: number; at: string } | null`. No comment, no match, or a number that is not finite-ish → `null`.
- `bodyFor` appends the marker line when `opts.scanned` is present, so it rides the same description rewrite as `stalls:`. Every description the script writes from now on carries both markers.
- Do not parse `at` inside `stall-issue.ts`. `mergedSince` arrives as a number; the script owns the clock read.

**`StallIssueOpts`** (`:27-42`) gains two required fields:

- `scanned: number` — MRs the label-filtered read returned this run.
- `mergedSince: number` — MRs merged in this project since the marker's `at`, or `0` when there is no marker. The script computes it as the `x-total` header of `GET /merge_requests?state=merged&updated_after=<at>&per_page=1` read through the existing `fetchFn`, in a `try`/`catch` that logs `merged-since unreadable (<msg>): treating as 0` and returns `0`. A failed read here makes the guard stricter (fewer allowed drops), which is the safe direction.

`stall-issue.ts` stays I/O-free.

**`StallIssueResult`** gains `reason?: string`. The close branch decides:

- No open issue → `{ action: "none" }` (unchanged).
- `const last = existing ? recordedScan(existing.description) : null`.
- Close only when `last !== null && opts.scanned >= last.scanned - opts.mergedSince`. On close, the description is left alone; the record of the good scan is the next run's problem.
- Otherwise → `{ action: "kept-open", issueIid, reason }` with
  `kept open: scanned=15 < last-good 38 - merged 2; treat as read failure, not a fix`.
  When `last === null` the reason is `kept open: no recorded scan; a first run closes nothing`.
  No `state_event`, no note. Keeping it open silently is better than a nightly comment on a tracker nobody changed; the CI trace carries the number.

**Stall path** (`stalled.length > 0`): `bodyFor(opts, digest)` now writes `scanned`, so the marker in the description always means "the last scan that wrote this body". A run that reports stalls rewrites the description on every change it already rewrites today, and that rewrite carries the new count.

**Script side** (`main`):

- Read the open stall issue before the scan, because `mergedSince` needs the marker's `at`. Order:
  1. `const openIssues = await client.listOpenIssuesByLabels([STALL_LABEL])`, take `openIssues[0]`, then `recordedScan(...)` for `at`.
  2. Fetch `mergedSince` with that timestamp.
  3. Scan, then hand `syncStallIssue` a pre-resolved list so the sink does not list twice: `listOpenIssues: () => Promise.resolve(openIssues)`.
- Log the result: `issue: ${result.action}${iid}${result.reason ? ` (${result.reason})` : ""}`.

**`src/integration/stall-issue.test.ts`:**

| case | expectation |
| --- | --- |
| clean run, `scanned=38`, body records `38` | closes (today's case at `:154`, updated to carry the marker) |
| clean run, `scanned=15`, body records `38` | `action: "kept-open"`, `updates` empty, `reason` contains `15` and `38` |
| first run, body has no marker | `kept-open`, `state_event` unset |
| `scanned=15`, `mergedSince=2`, body records `17` | closes (`15 >= 17 - 2`) |
| `scanned=15`, `mergedSince=0`, body records `16` | kept open by one, the boundary the guard exists for |
| stall run creates the body | description contains `<!-- scanned:38 at:… -->` |
| `recordedScan` | reads the marker, returns `null` for a body without it or with a malformed one |

`OPTS` in the test gains `scanned: 38, mergedSince: 0`; a first-run fixture overrides `scanned`.

## A3. The integration stage cannot exist without the test stage

`.gitlab-ci.yml` `test-integration-main` (`:246-260`) needs `deploy` and optional `publish-agents`. Pipeline `16353`, on the commit every red run was about, ran `deploy`, `wait`, `kit:assert-secrets` and nothing else, and read as green because the integration job was never created.

- Add `- job: test-node` to its `needs`, required, first in the list. `test-node` is `stage: test` in the same pipeline (`:92`), so the need is satisfiable.
- Leave `publish-agents (optional)` optional: a pipeline that legitimately skips the registry still ran its tests.
- Do not touch `test-integration` (the MR lane). Its MR pipelines already run `test-node`.
- The effect only shows on a main pipeline, which this branch cannot produce. The MR says so; do not fake a proof.

## Files

| file | change |
| --- | --- |
| `src/gitlab/client.ts` | `listMergeRequestsByLabels` |
| `src/gitlab/client.test.ts` | three cases |
| `scripts/report-stalled-merges.ts` | filtered read, new trace line, `mergedSince`, marker read, result log |
| `src/integration/stall-issue.ts` | `recordedScan`, `scanned`/`mergedSince` opts, `kept-open`, marker in `bodyFor` |
| `src/integration/stall-issue.test.ts` | cases above |
| `.gitlab-ci.yml` | one required `needs` entry |

Nothing else. No relay file, no new job, no new secret, no label.

## Acceptance

- `npm test` green, `npm run check:types` and `npm run lint` green (Node 26 as CI runs them).
- A local `--no-issue` run against this project prints `report-stalled-merges: read=<n> approved=<a> pages=<p>`. `<n>` equals the number of open MRs carrying `status::approved` or `status::deploy-approved`, and `<p>` is the page count of that read.
- A stubbed short read (`scanned` below `last - mergedSince`) leaves `#4`-style trackers untouched and prints `issue: kept-open #… (kept open: scanned=… )`. The trace never says `issue: closed` unless the scan covered the last recorded count.
- A first run against an issue with no marker closes nothing and says why.
- Commits gate order: the existing cases keep passing once `OPTS` gains `scanned`/`mergedSince`; none may silently rely on a default.

## How to verify locally

```bash
npm test -- src/gitlab/client.test.ts src/integration/stall-issue.test.ts
GITLAB_TOKEN="$GITLAB_GROUP_ACCESS_TOKEN" GITLAB_HOST=gitlab.techtailors.net \
  node --experimental-strip-types scripts/report-stalled-merges.ts \
  --project slopkit/agency --no-issue --min-age-hours 24
curl -s -H "PRIVATE-TOKEN: $TOKEN" \
  "https://gitlab.techtailors.net/api/v4/projects/slopkit%2Fagency/merge_requests?state=opened&labels=status::approved" | jq length
```

Run the `curl` with `labels=status::approved` and again with `labels=status::deploy-approved`; the two lengths add up to `read=`. `approved=` is `read=` minus the MRs whose labels carry no `WORK_LABELS` entry.

## Risks

1. **`scanned - merged` is a heuristic, and deliberately keeps the tracker open too often.** A real drop of more than the merges since the last run keeps the issue open one more night. One wrong non-close costs a night of noise; one wrong close costs the tracker, which is the bug.
2. **`x-total` may be absent or capped.** GitLab returns it for head/tail lists; when it is missing, `mergedSince` is `0`, which only makes the guard stricter. Never fail the run on it.
3. **The `test-node` need closes the observed shape, not every one.** GitLab runs a ruled-out `needs` job as `skipped` and the pipeline proceeds. `16353` was "job does not exist", which this closes. A vacuous green that recurs over a skipped need is a new finding, not a reason to widen this task.
4. **The status check reads first and counts second.** Between the label read and the merged count, a merge can land; the guard then allows slightly fewer drops than reality. Accepted, same direction as risk 1.

## Out of scope, recorded

- Reopening `#4` by hand: epic decision 1 says a later run files a fresh issue.
- `mergedSince` as a page listing (only the count is needed).
- Any relay or integration-test change: epic Task B.
