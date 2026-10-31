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

**What to build:** every check in this epic keeps answering the question it
answers today, but stops being able to answer it falsely. `stalled-merges` reads
approved MRs with the filter GitLab applies server-side, prints what it read,
and refuses to close its tracker on a read it cannot trust. The main pipeline
cannot reach the integration stage without a test stage. The relay's event ring
survives the pod its own deploy replaces, the push sync says what it did in that
ring, an expired integration wait prints the lines it saw, and a human approval
reaches `human::approved` whichever way it is given.

**Blocked by:** nothing. Both tasks start from `main`.

**Source:** `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` items 1-4
(spec `!99`, merged). Item 5 is recorded only and stays with `!88`.

**Spec quotes below are evidence, not instructions.** Where this plan disagrees
with the spec's sketch, the plan wins: see the planning passes.

## Decisions taken on 2026-10-31 (human, on this MR)

1. **`#4` is not reopened by hand.** A run after task A files a fresh issue if
   stalls exist; no code depends on it.
2. **A human approval must always create the label, for UI visibility.**
   In-tree check: the approval → label mirror **already ships**
   (`relay/server.ts:1852-1914`, `defaultSetHumanApproval` at `:836-849`, tests
   at `relay/server.test.ts:2447+`). What does not exist is the *merge* path:
   `action === "merge"` (`relay/server.ts:1677-1776`) never reads approvals and
   never rewrites labels, so a person who merges without pressing Approve —
   `!98`, 2026-10-30T08:49:45Z, `approved_by: []` — leaves no record. That is
   task C, and it is the reason item 4's `not_human_approved` message stays
   worth writing (B4, unchanged).
3. **The event ring goes in Postgres.** Task B builds it as specified.
4. **`[6b]` stays and is instrumented.** No unit-test replacement for the
   integration lane.

## Delivery shape

- Size: medium, split by risk, not by file count. Three tasks, land in any
  order (disjoint files).
- **Task A — no relay deploy (P1).** Spec items 1 and 2's `.gitlab-ci.yml` line.
  Files: `scripts/report-stalled-merges.ts`, `src/gitlab/client.ts`,
  `src/gitlab/client.test.ts`, `src/integration/stall-issue.ts`,
  `src/integration/stall-issue.test.ts`, `.gitlab-ci.yml`.
- **Task B — one deploy cycle (P1/P2).** Spec items 2 (relay half), 3, and
  item 4's message. Files: `relay/event-log.ts` (new),
  `relay/observability.ts`, `relay/console/app.ts`, `relay/server.ts`,
  `relay/Dockerfile`, `relay/dockerfile.test.ts`, `relay/observability.test.ts`,
  `tests/workflow.integration.ts`, `relay/server.test.ts`,
  `src/tools/core/gitlab-actions.ts`, `src/tools/gitlab-actions.test.ts`,
  `src/skills/implementing/SKILL.md`.
- **Task C — the merge reconciles the approval label (P2, decision 2).** Files:
  `relay/server.ts`, `relay/server.test.ts`. Rides the same deploy as B but is
  independent of it; if the deploy already happened, C is one restart.
- Item 5 is recorded only.

## Task A — no relay deploy (P1)

### A1. The stall read asks GitLab, and says what it read

`scripts/report-stalled-merges.ts:194-202` reads every open MR and filters
`labels` in memory. `GitLabMr.labels` is the state at read time, and a merge
rewrites it — that is how the 02:03 run saw `0 approved` while two approved MRs
were open.

- `src/gitlab/client.ts`: add `listMergeRequestsByLabels(labels: readonly string[])`
  beside `listOpenMergeRequests` (`:486-523`). Same paging loop over
  `x-next-page`, same `with_merge_status_recheck=true`, one request per
  label (`&labels=${encodeURIComponent(label)}`), results merged by iid. Do
  not pass `with_labels_details`.

  **Corrected 2026-10-31, measured on the live host.** The original instruction
  here was one request with `encodeURIComponent(labels.join(","))`, on the
  belief that GitLab ANDs the names in the parameter. Measured against
  `slopkit/agency`: `labels=status::approved` returns the one approved MR,
  `labels=status::deploy-approved` returns none, and both joined return none —
  as does `status::approved,status::approved`. Cross-scope pairs do AND
  (`status::approved,kit::docs` correctly returns only the MR carrying both).
  Two names from the same scope return nothing. The two approval labels are
  alternatives, so the joined form would have printed `read=0` on a night with
  an approved MR open — the same class of lie this task removes. `pages` is
  therefore the total across labels, not the length of one paging loop.
- `scripts/report-stalled-merges.ts`: call it once with `APPROVAL_LABELS`, keep
  the `WORK_LABELS` predicate (that filter is semantics, not a read of mutable
  state), and log
  `report-stalled-merges: read=<n> approved=<candidates> pages=<p>`.
  Return `pages` as a second field on the method's result — one extra field, not
  a second request.
- `src/gitlab/client.test.ts`: one case proving the query carries the encoded
  `labels=status::approved,status::deploy-approved` and follows `x-next-page`;
  one case proving a 403 rejects (the existing sibling case sets the pattern).

### A2. A shrinking read is a failure, not a fix

`syncStallIssue` closes on `stalled.length === 0`
(`src/integration/stall-issue.ts:147-156`). A read that returned a truncated or
unfiltered page closes the only tracker the group has.

- The last good `scanned` count rides in the description as an HTML comment
  beside the existing `<!-- stalls:… -->` marker:
  `<!-- scanned:38 at:2026-10-29T02:03:39Z -->`. Pure helper
  `recordedScan(description)` next to `issueAlreadyRecords`.
- `syncStallIssue` gains `scanned: number` and `mergedSince: number` on
  `StallIssueOpts`. The merged-since number is computed **in the script**
  (one `merge_requests?state=merged&updated_after=<at>` call, `<at>` from the
  recorded marker), so `stall-issue.ts` stays I/O-free and unit-testable.
- Close only when `scanned >= lastGood - mergedSince`, and never when there is
  no recorded count (a first run closes nothing). Otherwise keep it open, add
  `kept open: scanned=15 < last-good 38 - merged 2; treat as read failure, not a fix`
  to the result and the trace.
- A run that reports stalls writes the new `scanned` marker in the same
  description rewrite it already does.
- Tests in `src/integration/stall-issue.test.ts`: clean run at `scanned=38`
  against a body recording `38` closes (existing case, updated); clean run at
  `scanned=15` against `38` does not close and leaves `state_event` unset; a
  first run with no recorded count closes nothing; `mergedSince` large enough
  to cover the drop allows the close.

### A3. The integration stage cannot exist without the test stage

`.gitlab-ci.yml:246-260` `test-integration-main` has
`needs: [deploy, publish-agents (optional)]`. Pipeline `16353` — the pipeline of
the commit every red run was about — ran `deploy`, `wait`, `kit:assert-secrets`
and nothing else, and reads as green.

- Add `- job: test-node` as a **required** need. `test-node` is `.test_node` in
  the `test` stage (`:92`), so the need is satisfiable, and the integration job
  can no longer start in a pipeline that has no test stage.
- Leave `publish-agents (optional)` optional: a pipeline that legitimately skips
  the registry still ran its tests.
- Do not touch `test-integration` (the MR lane); its MR pipelines already run
  `test-node`.
- Verify on this MR's own pipeline: `test-integration` is unaffected and the
  main-pipeline edge shows after merge. A main pipeline cannot be produced from
  a branch, so the proof is post-merge — say so in the MR, do not fake it.

## Task B — one deploy cycle (P1/P2)

### B1. The event ring is in Postgres

`createRelayObservability` keeps `eventBuf` in process memory
(`relay/observability.ts:44-58`) and `deploy` replaces the pod nightly.

- New `relay/event-log.ts`, modeled on `relay/console/sessions.ts` (table
  created on first use, no migration step):
  - `createEventLog(pool: Pool)` → `{ append(row): Promise<void>; recent(limit): Promise<RelayEvent[]> }`
    over `create table if not exists relay_event (at timestamptz not null,
    kind text not null, project_id text, mr_iid int, role text, action text,
    session_name text, ok boolean, detail text)` plus an index on `at`.
  - 30-day retention: `delete from relay_event where at < now() - interval
    '30 days'` in the same batch as the insert, fire-and-forget. No cron.
  - `eventLogFromEnv(env)`: the DSN pair the console store already reads
    (`FLUE_DATABASE_URL || DATABASE_URL`, `relay/console/store-from-env.ts:19`),
    a small pool (`max: 2`, `connectionTimeoutMillis: 5_000`), `null` without a
    DSN. Share the console pool if that is shorter than opening a second one.
- `relay/observability.ts`: `createRelayObservability` gains optional
  `persist?: (row: RelayEvent) => void`, called from `recordEvent` inside
  `try { } catch { }` **after** the ring push — a database failure logs once
  (`relay: event log append failed: …`) and never blocks a webhook ack. The ack
  rule at `relay/server.ts:1178-1182` is untouched.
- `relay/server.ts`: wire `persist` from `eventLogFromEnv(env)` where the handler
  builds its observability.
- `/debug` and `/api/state.json` (`relay/server.ts:954-990`; payload typed
  `unknown` in `relay/console/app.ts:49`): read `recent(200)` and fall back to
  `obs.events(...)` when the log is unreachable or empty, adding
  `eventSource: "postgres" | "memory"` to the payload.
- `relay/Dockerfile`: `relay/event-log.ts` is a new `COPY` — `relay/dockerfile.test.ts`
  fails without it, and that test is the acceptance for "the module ships".
- `relay/observability.test.ts`: a `persist` that throws does not stop
  `recordEvent` returning the event; a probe for a successful append.

### B2. The push sync says what it did in the ring

`defaultSyncPushFromRef` (`relay/server.ts:609-643`) writes its summary and
failures with `console.log`/`console.error`, which only the console tee turns
into log lines.

- Add one `recordEvent({ kind: "push-sync", projectId, action: "sync", ok, detail })`
  for the summary line and one per failure in `result.failed.slice(0, 5)`, via
  the observability instance the handler already builds. With B1 this is a line
  a later job can read; without B1 it is one line more than the pod keeps.

### B3. An expired integration wait prints what the relay saw

`tests/workflow.integration.ts:809-815` waits on `syncMark` in the MR
description and fails with a bare `timed out after 180000ms`.

- **No change to `workflow-wait.ts` is needed.** `pollUntil` already calls
  `onTimeout` before the deadline throw
  (`src/integration/workflow-wait.ts:150-155`), the contract is documented in
  `PollUntilOpts` (`:103-104`), and `waitFor` already forwards it
  (`tests/workflow.integration.ts:306-335`). The module's "no GitLab I/O" rule
  stays satisfied.
- Add `dumpPushSyncLines(projectId)` beside `dumpRelayEvents` (`:280-300`):
  fetch `/api/state.json` with the console session the other dump uses, filter
  `events` for `kind === "push-sync"` on this child project, print the last
  five. Fall back to the shared `dumpRelayEvents(projectId)` when
  `/api/state.json` answers non-200, and say which failed.
- Pass it as `onTimeout` on the `[6b]` wait. The failure then distinguishes
  *never asked* from *asked and refused* from *asked and wrote nothing*.

### B4. The merge gate names what it is missing

Note: `relay/pipeline-wake.ts:102` uses the same string for a different refusal
("do not wake the developer"), so B4 changes only the merge-gate output.

- `src/tools/core/gitlab-actions.ts:426-432`: keep `reason:
  "not_human_approved"` (the implementing skill and any agent branching on it
  keep working) and add `detail`:
  `"approve the MR in GitLab (writes human::approved), or reach status::deploy-approved so the developer lane merges"`.
  `MergeOutput` is `Record<string, string | boolean>` (`:394`) — no type change.
- `src/tools/gitlab-actions.test.ts:335-350`: assert `detail` names
  `human::approved` and `status::deploy-approved`; leave the `reason`
  assertion alone.
- One sentence in `src/skills/implementing/SKILL.md:29` pointing at `detail`,
  so the developer repeats it rather than paraphrasing.

### B5. What B does *not* build

- No `human-approval` default-branch job. A job that fails whenever a person
  merges without the button is the red-pipeline noise this epic exists to
  remove, and decision 2 gives the visibility in the UI instead.

## Task C — a human merge leaves the approval label (P2)

Decision 2. The Approve-button path is already correct; the merge path is
silent, which is how `!98` reached `main` with `approved_by: []` and no label.

`relay/server.ts`, `action === "merge"` (`:1677`), before the split/documenter
branching:

- Read `labels` for `HUMAN.approved`. When it is already there, nothing to do.
- When it is absent: read the MR's approvals with the same `readApprovals` dep
  the approval branch uses (`:1867`). If at least one human (`!isBotUsername`)
  approved, write the label with the same `setHumanApproval` dep
  (`:836-849`) — the merge is the person's decision the button did not record.
- When no human approved anywhere, **do not invent an approval**: log
  `relay: mr merged with no human approval project=… mr=!…`. That line is the
  number the spec wanted from a CI job, now for free on the merge path.
- Ordering: label write first, dispatch second, so a slow or failed write never
  delays the split/documenter wake; the write is wrapped and logged on failure,
  never fatal — the MR is already merged.
- The merge branch currently returns early with `missingRuntime()` when
  `ctx.dispatchDeps` is null (`:1678`). Put the reconciliation **above** that
  guard: the label is a record about a merge that already happened and does not
  need the runtime.
- It does not re-dispatch: the merge's own wake is unchanged, and no engine
  loops on the label write (`hasKitOrStatusLabelChange` is not consulted on the
  `merge` action).

Tests in `relay/server.test.ts` — new `describe` for the merge path, matching the
existing `approvalDeps` shape:

1. merge with no `human::approved` and `approved_by: ["wito"]` → one
   `setHumanApproval` call with `approved: true`, and the child dispatch still
   happens (assert presence, not order by call index — the dep lists are
   ordered, not timestamped).
2. merge with `human::approved` already present → no `setHumanApproval` call.
3. merge with `approved_by: []` → no write, the no-human-approval line logged.
4. merge with `approved_by: ["kit-developer"]` only → no write (a bot's
   approval is not a human's).
5. merge with no `dispatchDeps` → the reconciliation still runs.

## Acceptance

Task A:

- `npm test` green, including the new `client` and `stall-issue` cases.
- A local `--no-issue` run prints a `read=`/`approved=`/`pages=` line whose
  `approved` count matches `GET /merge_requests?state=opened&labels=status::approved`.
- A stubbed short read leaves the issue untouched and prints `kept open`; the
  trace never says `issue: closed` unless the scan covered the last good count.

Task B:

- `npm test` green, including `relay/dockerfile.test.ts` and the merge-gate
  `detail` case.
- After the deploy, `/api/state.json` reports `eventSource: "postgres"` and
  contains at least one `dispatch` event written **before** the deploy that
  produced it — the one assertion proving the ring outlived a restart.
- A relay run with `FLUE_DATABASE_URL=""` reports `eventSource: "memory"` and
  still acks a webhook.
- A simulated `[6b]` timeout (short `AGENT_WAIT_MS`, sync stubbed off) prints
  the `push-sync` lines, or says the relay was never asked.

Task C:

- `npm test` green with the five merge-path cases.
- After the deploy, merge one MR by hand *without* pressing Approve: the merge
  webhook logs `relay: approval mirrored approved=true actor=…` and the MR shows
  `human::approved` in the GitLab UI. Then merge one where nobody approved:
  `relay: mr merged with no human approval`.

## Risks

1. **The `test-node` need can be skipped, not only absent.** GitLab runs a
   ruled-out `needs` job as `skipped` and the pipeline still proceeds. This
   closes the observed shape (`16353`: the job does not exist), not every one.
   If a vacuous green recurs, that is a new finding, not a fix smuggled here.
2. **`scanned - merged` is a heuristic, deliberately conservative.** A real drop
   can keep the tracker open one night. One wrong non-close costs a night of
   noise; one wrong close costs the tracker, which is the bug.
3. **The event table is written on the webhook ack path.** Fire-and-forget keeps
   the ack fast, but a slow database grows an unhandled-promise backlog. Bound
   it with a small queue (`max 100`, drop-and-count on overflow) or rely on the
   pool's backpressure — pick one and say which in the commit message.
4. **`eventSource: "postgres"` with zero rows** is indistinguishable from a
   working ring on a quiet day. B's acceptance case (an event older than the
   deploy) is the only real proof.
5. **Task C writes a label on a merged MR.** A failed write must never turn a
   successful merge into an error response to GitLab — GitLab would record a
   failed delivery and, after four, disable the hook. Wrap, log, continue.
6. **Decision 2 is narrower than "always".** C records a human's approval that
   GitLab holds but the button did not. It does not fabricate an approval for a
   merge nobody approved; that case is logged so it can be counted.

## Out of scope, recorded

- `#4` stays closed (decision 1).
- No `human-approval` CI job (B5).
- Item 5 (the steward's early page check) stays with `!88`.
- The `not_human_approved` string in `relay/pipeline-wake.ts:102` is a different
  refusal and is not changed.
