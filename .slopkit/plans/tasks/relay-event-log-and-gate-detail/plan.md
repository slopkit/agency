---
title: The relay keeps its event ring in Postgres, prints push-sync lines, and names the missing approval
status: "status::draft"
kind: task
parent: checks-that-read-back-what-they-claim
spec: steward-green-nightly-that-fails
source_mr_iid: 105
split_from_mr_iid: 105
mr_iid: 110
---
Spec: `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` items 2 (relay half), 3, and 4's message (spec MR !99). Epic: `.slopkit/plans/epics/checks-that-read-back-what-they-claim/plan.md`, Task B. One relay deploy cycle.

**Outcome:** the relay's record of a dispatch survives the pod its own deploy replaces, the push sync says what it did in that record, an expired integration wait prints the lines it saw, and a blocked merge names the approval it is missing.

**Files:** `relay/event-log.ts` (new), `relay/observability.ts`, `relay/console/app.ts`, `relay/server.ts`, `relay/Dockerfile`, `relay/dockerfile.test.ts`, `relay/observability.test.ts`, `tests/workflow.integration.ts`, `src/tools/core/gitlab-actions.ts`, `src/tools/gitlab-actions.test.ts`, `src/skills/implementing/SKILL.md`.

## B1. The event ring is in Postgres

- New `relay/event-log.ts`, modeled on `relay/console/sessions.ts` (table created on first use, no migration step): `createEventLog(pool)` → `{ append(row), recent(limit) }` over `create table if not exists relay_event (...)` plus an index on `at`; 30-day retention `delete` in the same batch as the insert, fire-and-forget, no cron. `eventLogFromEnv(env)` reads the console DSN pair (`FLUE_DATABASE_URL || DATABASE_URL`), a small pool (`max: 2`, `connectionTimeoutMillis: 5_000`), `null` without a DSN. Share the console pool if that is shorter.
- `relay/observability.ts`: `createRelayObservability` gains optional `persist?: (row) => void`, called from `recordEvent` inside `try {} catch {}` **after** the ring push. A DB failure logs once and never blocks a webhook ack.
- `relay/server.ts`: wire `persist` from `eventLogFromEnv(env)`; `/debug` and `/api/state.json` read `recent(200)`, fall back to `obs.events(...)` when the log is unreachable or empty, and add `eventSource: "postgres" | "memory"` to the payload (`relay/console/app.ts` payload type is `unknown`).
- `relay/Dockerfile`: `COPY` the new module — `relay/dockerfile.test.ts` fails without it, and that test is the acceptance for "the module ships".
- `relay/observability.test.ts`: a `persist` that throws does not stop `recordEvent`; a probe for a successful append.
- Pick one backpressure answer (a bounded queue, `max 100`, drop-and-count on overflow, **or** pool backpressure) and say which in the commit message (epic risk 3).

## B2. The push sync says what it did in the ring

`defaultSyncPushFromRef` (`relay/server.ts:609-643`): one `recordEvent({ kind: "push-sync", projectId, action: "sync", ok, detail })` for the summary line and one per failure in `result.failed.slice(0, 5)`.

## B3. An expired integration wait prints what the relay saw

- No change to `workflow-wait.ts`: `pollUntil` already calls `onTimeout` (`src/integration/workflow-wait.ts:150-155`) and `waitFor` forwards it.
- Add `dumpPushSyncLines(projectId)` beside `dumpRelayEvents` (`tests/workflow.integration.ts:280-300`): filter `/api/state.json` events for `kind === "push-sync"` on the child project, print the last five; fall back to `dumpRelayEvents(projectId)` on a non-200 and say which failed. Pass it as `onTimeout` on the `[6b]` wait.

## B4. The merge gate names what it is missing

- `src/tools/core/gitlab-actions.ts:426-432`: keep `reason: "not_human_approved"` and add `detail: "approve the MR in GitLab (writes human::approved), or reach status::deploy-approved so the developer lane merges"`.
- `src/tools/gitlab-actions.test.ts:335-350`: assert `detail` names `human::approved` and `status::deploy-approved`; leave the `reason` assertion alone.
- One sentence in `src/skills/implementing/SKILL.md:29` pointing at `detail`.
- Do not touch the same string in `relay/pipeline-wake.ts:102` (a different refusal).

## Acceptance

- `npm test` green, including `relay/dockerfile.test.ts` and the merge-gate `detail` case.
- After the deploy, `/api/state.json` reports `eventSource: "postgres"` and contains at least one `dispatch` event written **before** the deploy that produced it — the one assertion proving the ring outlived a restart.
- A relay run with `FLUE_DATABASE_URL=""` reports `eventSource: "memory"` and still acks a webhook.
- A simulated `[6b]` timeout (short `AGENT_WAIT_MS`, sync stubbed off) prints the `push-sync` lines, or says the relay was never asked.

## Out of scope

- No `human-approval` default-branch job; the visibility comes from the merge reconciliation in the sibling task.
