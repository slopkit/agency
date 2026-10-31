---
title: A check that cannot say 'nothing found' when it could not look
status: "status::draft"
kind: epic
spec: steward-green-nightly-that-fails
source_mr_iid: 99
split_from_mr_iid: 99
mr_iid: 105
---
# A check that cannot say "nothing found" when it could not look

**What to build:** every check in this epic keeps answering the same question it
answers today, but stops being able to answer it falsely. `stalled-merges` reads
approved MRs with the filter GitLab applies server-side, prints what it read,
and refuses to close its tracker on a read it cannot trust. The main pipeline
cannot reach the integration stage without a test stage. The relay's event ring
survives the pod its own deploy replaces, the push sync says what it did in that
ring, an expired integration wait prints the lines it saw, and the merge gate's
`not_human_approved` names the label and the two ways it gets written.

**Blocked by:** nothing. Both tasks start from `main`.

**Source:** `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` items 1-4
(spec `!99`, merged). Item 5 is recorded only and stays with `!88`.

**Spec quotes below are evidence, not instructions.** Where this plan disagrees
with the spec's sketch, the plan wins: see *Planning pass 2026-10-31*.

## Delivery shape

- Size: medium, split by risk, not by file count.
- **Task A — no relay deploy (P1).** Spec items 1 and 2's `.gitlab-ci.yml` line.
  Files: `scripts/report-stalled-merges.ts`, `src/gitlab/client.ts`,
  `src/gitlab/client.test.ts`, `src/integration/stall-issue.ts`,
  `src/integration/stall-issue.test.ts`, `.gitlab-ci.yml`.
- **Task B — one deploy cycle (P1/P2).** Spec items 2 (relay half) and 3, plus
  item 4's message. Files: `relay/event-log.ts` (new), `relay/observability.ts`,
  `relay/console/app.ts`, `relay/server.ts`, `relay/Dockerfile`,
  `relay/dockerfile.test.ts`, `relay/server.test.ts`,
  `src/integration/workflow-wait.ts`, `src/integration/workflow-wait.test.ts`,
  `tests/workflow.integration.ts`, `src/tools/core/gitlab-actions.ts`,
  `src/tools/gitlab-actions.test.ts`, `src/skills/implementing/SKILL.md`.
- Land in either order. A touches no file B touches.

## Task A — no relay deploy (P1)

### A1. The stall read asks GitLab, and says what it read

`scripts/report-stalled-merges.ts:194-202` reads every open MR and filters
`labels` in memory. `GitLabMr.labels` is the state at read time, and a merge
rewrites it — that is how the 02:03 run saw `0 approved` while two approved MRs
were open.

- `src/gitlab/client.ts`: add `listMergeRequestsByLabels(labels: readonly string[])`
  beside `listOpenMergeRequests` (`:486-523`). Same paging loop over
  `x-next-page`, same `with_merge_status_recheck=true`, plus
  `&labels=${encodeURIComponent(labels.join(","))}` (GitLab ANDs label names
  within the parameter). Do not pass `with_labels_details`.
- `scripts/report-stalled-merges.ts`: call it once with `APPROVAL_LABELS`, keep
  the `WORK_LABELS` predicate (that filter is semantics, not a read of mutable
  state), and log
  `report-stalled-merges: read=<n> approved=<candidates> pages=<p>`.
  Return `pages` from the client method or derive it from the URL list — one
  extra field on the return, not a second request.
- `src/gitlab/client.test.ts`: one case that the query carries the encoded
  `labels=status::approved,status::deploy-approved` and follows `x-next-page`;
  one case that a 403 rejects (the existing sibling case sets the pattern).

### A2. A shrinking read is a failure, not a fix

`syncStallIssue` closes on `stalled.length === 0`
(`src/integration/stall-issue.ts:147-156`). A read that returned a truncated
page closes the only tracker the group has.

- The last good `scanned` count rides in the description as an HTML comment,
  beside the existing `<!-- stalls:… -->` marker:
  `<!-- scanned:38 at:2026-10-29T02:03:39Z -->`. Pure helper
  `recordedScan(description)` next to `issueAlreadyRecords`.
- `syncStallIssue` receives `scanned: number` (new field on
  `StallIssueOpts`) and the number of MRs merged since that run — read from the
  MRs the report already lists, i.e. `listOpenMergeRequests("all")` count minus
  the last-recorded open count is **not** used; instead the report passes
  `mergedSinceLastRun` computed from the issue's `at:` timestamp with one
  `merge_requests?state=merged&updated_after=<at>` call. Keep that call in the
  script, pass the number in, keep `stall-issue.ts` I/O-free.
- Close only when `scanned >= lastGood - mergedSince` (and never when there is
  no recorded count — a first run closes nothing). Otherwise return
  `{ action: "unchanged" }` after a comment
  `kept open: scanned=15 < last-good 38 - merged 2; treat as read failure, not a fix`.
  Name the shape in the result and the trace: spec line
  `issue: kept #4 open (scanned=15 < last-good 38 - merged 0; …)`.
- A run that reports stalls writes the new `scanned` marker in the same
  description rewrite it already does.
- Tests in `src/integration/stall-issue.test.ts`: clean run with
  `scanned=38` against a body recording `scanned=38` closes (existing case,
  updated); clean run with `scanned=15` against a body recording `38` returns
  not-closed and leaves `state_event` unset; a first run with no recorded count
  closes nothing; `mergedSince` large enough to cover the drop allows the close.

### A3. The integration stage cannot exist without the test stage

`.gitlab-ci.yml:246-260` `test-integration-main` has
`needs: [deploy, publish-agents (optional)]`. Pipeline `16353` — the pipeline of
the commit every red run was about — ran `deploy`, `wait`, `kit:assert-secrets`
and nothing else, and reads as green.

- Add `- job: test-node` as a required need. `test-node` is `.test_node` in the
  `test` stage (`:92`), so the need is satisfiable and the integration job then
  cannot start in a pipeline without a test stage.
- Leave `publish-agents (optional)` optional: a pipeline that legitimately
  skips the registry is still a pipeline that ran its tests.
- Do not change `test-integration` (MR lane). It already needs
  `deploy_review` and its MR pipelines run `test-node`.
- Verify on the pushed commit: the main pipeline shows `test-integration-main`
  waiting on `test-node`, and `glab ci view` lists no path where it starts
  alone. A skipped `test-node` is still out of reach — see *Risks*.

## Task B — one deploy cycle (P1/P2)

### B1. The event ring is in Postgres

Today `createRelayObservability` keeps `eventBuf` in process memory
(`relay/observability.ts:44-58`) and `deploy` replaces the pod nightly.

- New `relay/event-log.ts`, modeled on `relay/console/sessions.ts` (table
  created on first use, `Pool` shared by the process, no migration step):
  - `createEventLog(pool: Pool)` → `{ append(row): Promise<void>; recent(limit): Promise<RelayEvent[]> }`
    with `create table if not exists relay_event (at timestamptz not null, kind
    text not null, project_id text, mr_iid int, role text, action text,
    session_name text, ok boolean, detail text)` and an index on `at`.
  - 30-day retention implemented cheapest-correct: a `delete from relay_event
    where at < now() - interval '30 days'` in the same statement batch as the
    insert, fire-and-forget. Do not build a cron.
  - `eventLogFromEnv(env)` beside `sessionStoreFromEnv`: same DSN pair
    (`FLUE_DATABASE_URL || DATABASE_URL`), a small pool (`max: 2`,
    `connectionTimeoutMillis: 5_000`), `null` when there is no DSN. Reuse the
    console pool rather than opening a second one if that is one line shorter.
- `relay/observability.ts`: `createRelayObservability` gains an optional
  `persist?: (row: RelayEvent) => void`. `recordEvent` calls it inside
  `try { } catch { }` after pushing to the ring, so a database failure logs
  once (`relay: event log append failed: …`) and never blocks a webhook ack —
  the ack rule at `relay/server.ts:1178-1182` is untouched.
- `relay/server.ts`: wire `persist` from `eventLogFromEnv(env)` at
  `createRelayHandler` construction.
- `/debug` and `/api/state.json` (both in `relay/server.ts:954-990`, payload
  typed `unknown` in `relay/console/app.ts:49`): read `recent(200)` and fall
  back to `obs.events(...)` when the log is unreachable or empty, and say which
  source answered — one `eventSource: "postgres" | "memory"` field the
  dashboard renders as a line. That field is what keeps tomorrow's post-mortem
  from mistaking an empty table for an empty day.
- `relay/Dockerfile`: `relay/event-log.ts` is a new `COPY` — `relay/dockerfile.test.ts`
  fails without it, which is the point of that test.
- `observability.test.ts`: a `persist` that throws does not stop `recordEvent`
  returning the event; a probe for a successful append.

### B2. The push sync says what it did in the ring

`defaultSyncPushFromRef` (`relay/server.ts:609-643`) writes its summary and
failures with `console.log`/`console.error`, which only the console tee turns
into log lines.

- Add `recordEvent({ kind: "push-sync", projectId, action: "sync", ok, detail })`
  for the summary line and one per failure in `result.failed.slice(0, 5)`, via
  the observability instance the handler already builds. With B1 this is the
  line a later job can read; without B1 it is one line more than the pod keeps.

### B3. An expired integration wait prints what the relay saw

`tests/workflow.integration.ts:809-815` waits on `syncMark` in the MR
description and fails with a bare `timed out after 180000ms`.

- The wait already has a decorator: `waitFor(…, options)` in
  `tests/workflow.integration.ts:306-335` forwards `onTimeout` into
  `pollUntil`, and `pollUntil` already calls `onTimeout` before the deadline
  throw (`src/integration/workflow-wait.ts:150-155`, contract documented in
  `PollUntilOpts`, `:103-104`). **No change to `workflow-wait.ts` is needed**;
  the spec's "keep this module free of I/O" note is already satisfied.
- Add `dumpPushSyncLines(projectId)` beside `dumpRelayEvents`
  (`tests/workflow.integration.ts:280-300`): fetch `/api/state.json` with the
  console session the other dump uses, filter `events` for
  `kind === "push-sync" && projectId === String(childId)`, print the last five.
  Fall back to the shared `dumpRelayEvents(projectId)` (`:280-300`, already an
  `onTimeout` elsewhere) when `/api/state.json` answers non-200, and say which
  failed.
- Pass it as `onTimeout` on the `[6b]` wait. The failure then names whether the
  relay was never asked, asked and refused, or asked and wrote nothing.

### B4. The merge gate names what it is missing

`src/tools/core/gitlab-actions.ts:426-432` returns
`{ merged: false, reason: "not_human_approved" }` and says nothing else.

- Keep `reason` as is — `src/skills/implementing/SKILL.md:29` and any agent
  that branches on it keep working — and add `detail`:
  `"approve the MR in GitLab (writes human::approved), or reach status::deploy-approved so the developer lane merges"`.
  `MergeOutput` is `Record<string, string | boolean>` (`:394`), so a second
  string is enough; no type change.
- `src/tools/gitlab-actions.test.ts:335-350`: assert `detail` names
  `human::approved` and `status::deploy-approved`. Leave the `reason`
  assertion alone — it pins the contract other code branches on.
- One sentence in `src/skills/implementing/SKILL.md:29` pointing at `detail`,
  so the developer repeats it verbatim instead of paraphrasing.

### B5. What B does *not* build

- No `human-approval` default-branch job. The spec's item 4 lists it as
  `allow_failure: false`, and a job that fails every time a person merges
  without the button is a red pipeline people learn to ignore — the pattern
  this epic exists to remove. Recorded for the human instead (see
  *Open questions*, Q2).
- No new environment variable, secret or ACL row. B reuses
  `FLUE_DATABASE_URL`, which `deploy.nix:57-66` already composes and
  `kit:assert-secrets` already proves.

## Acceptance

Task A:

- `npm test` green, including the new `client` and `stall-issue` cases.
- A local `--no-issue` run prints a `read=`/`approved=`/`pages=` line whose
  `approved` count matches
  `GET /merge_requests?state=opened&labels=status::approved`.
- A simulated short read (a stubbed client) leaves the issue untouched and
  prints the `kept open` line; the trace never says `issue: closed` unless the
  scan covered the last good count.
- The main pipeline after merge shows `test-integration-main` needing
  `test-node`; the pre-merge pipeline on this branch shows the same edge.

Task B:

- `npm test` green, including `relay/dockerfile.test.ts` (proves the new
  module ships) and the merge-gate `detail` case.
- After the deploy, `/api/state.json` reports `eventSource: "postgres"` and
  contains at least one `dispatch` event written before the deploy that
  produced it — the one assertion that proves the ring outlived a restart.
- A forced `FLUE_DATABASE_URL=""` relay (`npm start` locally) reports
  `eventSource: "memory"` and still acks a webhook.
- Simulating a `[6b]` timeout (short `AGENT_WAIT_MS`, sync stubbed off) prints
  the `push-sync` lines or says the relay was never asked.

## Risks

1. **The `test-node` need can be skipped, not only absent.** GitLab executes a
   `needs` job as `skipped` when its own rules do not match, and a `skipped`
   need still lets the pipeline proceed. This closes the observed shape
   (`16353`: the job does not exist) and not every possible one. Do not paper
   over it with a second guard in the same task; if the pipeline after merge
   shows a vacuous green again, that is a new finding.
2. **`scanned - merged` is a heuristic.** It is deliberately conservative: a
   real drop in open MRs can keep a tracker open one night. One wrong
   non-close costs a night of noise; one wrong close costs the tracker, which
   is the bug.
3. **`with_merge_status_recheck=true` on a label-filtered list** recomputes
   merge refs for the returned page only. Candidates are few (3 on a busy day),
   so the cost is lower than today's full listing.
4. **The event table is written on the webhook ack path.** Fire-and-forget
   keeps the ack fast, but a slow database grows an unhandled-promise backlog.
   Bound it with a small in-process queue (`max 100`, drop-and-count on
   overflow) or accept the pool's backpressure — pick one in the code and say
   which in the commit message.
5. **`eventSource: "postgres"` with zero rows** is indistinguishable from a
   working ring on a quiet day. B1's acceptance case (an event older than the
   deploy) is the only real proof; do it before calling B done.
6. **Two tasks, one epic MR each.** No ordering constraint; both can be planned
   and developed in parallel.

## Open questions for the human (decisions, not blockers)

1. **Q1 (spec): `#4` reopen.** Out of scope for this epic — it is one click in
   GitLab, not a code change. Task A's guard does not resurrect a closed issue;
   a run after the fix files a fresh one if stalls exist. Recommend reopening
   by hand now if the tracker is wanted in the meantime.
2. **Q2 (spec): `human::approved` on a merge.** Not built here. The epic makes
   the label visible when it is missing; whether a human *merge* should also
   record it is a question about what the label means and stays with the human.
3. **Q3 (spec): the event ring in Postgres.** Planned as the spec proposes
   (B1), because the relay already has the database and the alternative — "no
   store" — leaves the next integration red equally unexplained. Say so now if
   you would rather keep the relay stateless.
4. **Q4 (spec): instrument `[6b]` or drop it.** Planned as instrument (B3); it
   is the only end-to-end cover of the push webhook, and B3 costs one
   `onTimeout` hook. If you prefer the unit-test route, B3 shrinks and `[6b]`
   goes away — say so before B is developed.
5. **Q5 (spec): steward pause.** Out of scope; unchanged.
6. **New: the `human-approval` job.** Deliberately dropped from B (see B5).
   If you want the number, it belongs on the steward's daily page, not on the
   default branch as a pipeline gate.
