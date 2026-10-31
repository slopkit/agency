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
Spec: `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` items 2 (relay half), 3, and 4's message (spec MR !99). Epic: `.slopkit/plans/epics/checks-that-read-back-what-they-claim/plan.md`, Task B — this file is the file-level version of that section, verified against the checkout on 2026-10-31.

**Outcome:** the relay's record of a dispatch survives the pod its own deploy replaces, the push sync says what it did in that record, an expired integration wait prints the lines it saw, and a blocked merge names the approval it is missing.

**One relay deploy cycle.** Four changes, twelve files, no new secret, no new label, no new variable.

## Where the code actually is

Read at `main = c58356c`, corrections to the epic's line numbers in brackets:

| Claim | Reality |
| --- | --- |
| `stateJson()` (`relay/server.ts:977-985`) returns the payload | It returns `events: obs.events(80)`; `debugPage()` (`:953-975`) renders `events: obs.events(40)`. Only the renderer and the poller differ. [epic says `:954-990`, correct] |
| `/api/state` is reachable without a session | **No.** `relay/console/app.ts:127-132` gates `/api/state` (and `/api/specs`, `/api/inbox`, …) behind `withSession`. `relay/server.test.ts:287` pins the 401. B3 cannot read it the way `dumpRelayEvents` reads `/api/state` today. |
| `dumpRelayEvents` (`tests/workflow.integration.ts:263-298`) fetches `/api/state` | True today, and it would print `HTTP 401` on every timeout — the existing dump has the same bug. Not this task's job to fix the general case, but B3 must not inherit it. |
| `createRelayObservability` is built in `relay/server.ts` | It is built **inside `relay/observability.ts`** (`shared` at `:117`, `getRelayObservability()`, `setRelayObservability()`), and `relay/server.ts` only calls `getRelayObservability()` at `:954` and `:978`. There is no "where the handler builds its observability" to wire. |
| A DSN pool would be new | `relay/dispatch.ts:433` already holds one process-wide `relayPool: Pool` (`max: 2`) built from the same `FLUE_DATABASE_URL \|\| DATABASE_URL` pair (`transcriptReaderFromEnv`, `:1443-1466`). It is module-private. |
| The push sync has observability to record into | `defaultSyncPushFromRef` (`relay/server.ts:609-643`) takes `(opts, env)` and imports `recordEvent` from nowhere; it writes `console.log`/`console.error` only, and the console tee (`observability.ts:136-155`) turns those into **log** lines, not events. |

## B1. The event ring is in Postgres

- **New `relay/event-log.ts`**, modeled on `relay/console/sessions.ts`: table created on first use (`create table if not exists relay_event (at timestamptz not null, kind text not null, project_id text, mr_iid int, role text, action text, session_name text, ok boolean, detail text)`, plus `create index if not exists relay_event_at on relay_event (at desc)`). Two statements in one `pool.query` call or a single `;`-joined string, as `sessions.ts` does with its single `CREATE_TABLE`.
  - `createEventLog(pool)` → `{ append(row: RelayEvent): Promise<void>; recent(limit: number): Promise<RelayEvent[]> }`. `recent` maps snake_case back to the `RelayEvent` camelCase shape (`observability.ts:3-13`), so the dashboard and the integration dump read one type.
  - Retention: `delete from relay_event where at < now() - interval '30 days'` as its own fire-and-forget `pool.query` on the same append, never awaited, `.catch(() => {})`. No cron, no migration step.
  - `eventLogFromEnv(env)`: `null` without a DSN; otherwise a dedicated `Pool` (`max: 2`, `connectionTimeoutMillis: 5_000`). It does **not** reuse `dispatch.ts`'s private `relayPool` — exporting that pool for a fire-and-forget writer would couple the transcript detector's connections to a path that runs on every webhook. Say that in the commit message.
- **`relay/observability.ts`**: `createRelayObservability` opts gain `persist?: (row: RelayEvent) => void`; `recordEvent` calls it **after** the ring push, inside `try {} catch {}`, and on the first failure only logs once (`relay: event log append failed: …`, a `console.error` that the tee records as a log line — not an event, which would recurse). The `RelayObservability` type is unchanged; `persist` is construction-time only, so nothing that swaps the singleton has to know about it.
- **`relay/server.ts`**: `setRelayObservability(createRelayObservability({ persist }))` once next to the other process singletons near `:926-941`, with `persist` from `eventLogFromEnv(env)` (undefined when `null`). Do this at handler construction, not per request.
- **`/debug` and `/api/state`** (`:953-985`): both read `recent(200)` and fall back to `obs.events(...)` when the log is `null` or the read rejects or returns zero rows; the payload gains `eventSource: "postgres" | "memory"`. `/debug`'s `renderRelayDashboard` takes the resolved list plus a source label (`relay/console/app.ts` payload stays `unknown`; `relay/ui` renders no event fields today, so the source is only visible in the JSON — see the acceptance note).
- **`relay/Dockerfile`**: add `relay/event-log.ts` to the `COPY` list on line 8. `relay/dockerfile.test.ts` walks `server.ts`'s local imports and fails while it is missing — that test is the acceptance for "the module ships", and it only covers direct `server.ts` imports, which is enough because `server.ts` is the one that calls it.
- **`relay/observability.test.ts`**: a `persist` that throws still returns the event from `recordEvent`; a `persist` that succeeds receives the same object; `persist` is not called for `recordLog`.
- **Backpressure (epic risk 3) — pick the pool's.** No in-process queue: `persist` is a no-op call into the pool with `max: 2`, and a saturated pool surfaces as the handler's single logged failure, not an unbounded promise list. Say "pool backpressure, no queue" in the commit message. Tests stay green because they never touch a DSN.

## B2. The push sync says what it did in the ring

`defaultSyncPushFromRef` has no observability in scope, so give it one, injected:

- Change the signature to `(opts: { projectId: string; sha: string; recordEvent?: RelayObservability["recordEvent"] }, env)` and default to `getRelayObservability().recordEvent` inside, so `relay/server.test.ts:1497-1601`'s existing `syncPushFromRef` stubs are untouched.
- Two events: one `recordEvent({ kind: "push-sync", projectId, action: "sync", ok: result.failed.length === 0, detail: "updated=… unchanged=… skipped=… failed=…" })` for the summary (same numbers as the `console.log` line at `:633-638`), and one per failure in `result.failed.slice(0, 5)` with `ok: false, detail: "<path>: <message>"`.
- Also one for the `no GITLAB_TOKEN` early return (`:614-619`) — `ok: false, detail: "no GITLAB_TOKEN"`. That is the "asked and could not look" answer B3 needs.
- The `console.log`/`console.error` lines stay; the tee still feeds the log ring.

## B3. An expired integration wait prints what the relay saw

`pollUntil` already calls `onTimeout` before the deadline throw (`src/integration/workflow-wait.ts:150-156`) and `waitFor` forwards it (`tests/workflow.integration.ts:306-336`). No change to `workflow-wait.ts` — keep it I/O-free.

- **`/api/state` and `/debug` are both console-session routes** (`relay/console/app.ts:127-140` calls `withSession`), and the integration job has no console cookie — so `dumpPushSyncLines` cannot read them, and today's `dumpRelayEvents` in fact prints `HTTP 401` on every timeout. The plan adds the smallest route that the job *can* read:
  - `GET /api/events?limit=` on the web sub-app, gated on the webhook token the job already holds: `x-gitlab-token` compared to `KIT_WEBHOOK_TOKEN` exactly as `POST /hooks/gitlab` does (`relay/server.ts:1131-1146` — the same header, the same fail-closed rule, 401 for missing or wrong). The integration job already has that value in `process.env.KIT_WEBHOOK_TOKEN` (`tests/workflow.integration.ts:640-641`). Returns `{ eventSource: "postgres" | "memory", events: RelayEvent[] }` from the same resolution B1 built, `limit` clamped to 200.
  - Inject it as one dep on the handler beside `stateJson` (`relay/server.ts:977`) so `server.test.ts` can drive it with a fake observability and no database.
- **New `dumpPushSyncLines(projectId)` beside `dumpRelayEvents` (`tests/workflow.integration.ts:263-298`)**: fetch `/api/events` from the relay origin with `x-gitlab-token: $KIT_WEBHOOK_TOKEN`, filter `kind === "push-sync"` and `projectId === String(projectId)`, print the last five plus `eventSource`. On a non-200 or a thrown fetch print `relay events: HTTP <status>` / `relay events: fetch failed <message>` and fall back to `dumpRelayEvents(projectId)`. It also resolves the 401 the existing dump prints.
- `dumpPushSyncLines(projectId)` then fetches `/api/events`, filters `kind === "push-sync"` and `projectId === String(projectId)`, prints the last five plus `eventSource`, and on a non-200 or a thrown fetch prints `relay events: HTTP <status>` / `relay events: fetch failed <message>` and falls back to `dumpRelayEvents(projectId)`. Pass it as `onTimeout` on the `[6b]` wait (`:809-819`). Leave the other four `onTimeout: () => dumpRelayEvents(...)` call sites alone — out of scope, one call site changed.
- `[6b]` itself is unchanged in what it waits for (`syncMark` in the description).
- New files touched: `relay/console/app.ts` (route), `relay/server.ts` (dep), `relay/server.test.ts` (one case: 401 without the token, 200 with it and the shape `{ eventSource, events }`), `tests/workflow.integration.ts`.

## B4. The merge gate names what it is missing

- `src/tools/core/gitlab-actions.ts:426-432`: keep `reason: "not_human_approved"` and add
  `detail: "approve the MR in GitLab (writes human::approved), or reach status::deploy-approved so the developer lane merges"`.
  `MergeOutput` is `Record<string, string | boolean>` (`:394`) — no type change.
- `src/tools/gitlab-actions.test.ts:335-348`: assert `detail` contains `human::approved` and `status::deploy-approved`; leave the `reason` assertion alone.
- One sentence in `src/skills/implementing/SKILL.md:29` (the `not_human_approved` bullet) pointing at `detail`, so the developer repeats it rather than paraphrasing.
- Do **not** touch the same string in `relay/pipeline-wake.ts:102` (a different refusal).

## Step order (one MR, one deploy)

1. `relay/event-log.ts` + `relay/observability.test.ts` cases — pure unit, no wiring. `npm test`.
2. `relay/server.ts` singleton + `/debug` + `/api/state` + `relay/Dockerfile`. `relay/dockerfile.test.ts` green.
3. `/api/events` route + its `server.test.ts` case.
4. B2 events in `defaultSyncPushFromRef`.
5. B3 `dumpPushSyncLines` + the `[6b]` `onTimeout`.
6. B4 gate string, its test, the skill sentence.
7. `npm test`, then `status::ready-for-review` (developer undrafts; this MR stays draft until then).

## Acceptance

- `npm test` green, including `relay/dockerfile.test.ts`, the new `observability` persist cases, the `/api/events` auth case, and the merge-gate `detail` case.
- **The restart case** (the only real proof, epic risk 4): note a dispatch event's identity (`kind=dispatch`, `sessionName`, `at`) **before** the deploy that ships this, then after it `GET /api/events` with the token reports `eventSource: "postgres"` and still contains that `at`. A `postgres` source with zero rows is not evidence of anything.
- A relay started with `FLUE_DATABASE_URL=""` reports `eventSource: "memory"` and still answers `200`/`204` to a webhook — the ack rule at `relay/server.ts:1178-1182` untouched.
- A simulated `[6b]` timeout (`AGENT_WAIT_MS` short, sync stubbed off) prints either the `push-sync` lines or `relay events: … no push-sync events`, never a bare `timed out after 180000ms` and never `HTTP 401`.
- The merge gate against an unapproved MR answers with `detail` naming both routes.

## Risks

1. **`setRelayObservability` is process-global.** A unit test that installs a persisting instance leaks into the next test file unless it resets; put the `afterEach` in the file that sets it (`relay/observability.test.ts` already imports only `createRelayObservability`, so use `createRelayObservability({ persist })` directly and never the singleton).
2. **The `/api/events` route is a new surface.** Gate it on `KIT_WEBHOOK_TOKEN` exactly as the hook is (fail-closed when unset), because it exposes the same event metadata `/debug` shows a signed-in person. That token is already in the integration job's env, so this costs no new secret.
3. **A failed append on the ack path.** Covered by `try/catch` + one log line; the pool has `connectionTimeoutMillis: 5_000`, and `persist` is never awaited by `recordEvent`'s caller beyond the sync call — it returns `void`, so a slow database cannot delay the ack. If a test proves otherwise, that is a finding, not a tweak.
4. **`eventSource: "postgres"` with an empty table** after deploy is the quiet-day false positive (epic risk 4) — the acceptance case above is the only honest check.
5. **B3 adds a route that the plan did not originally carry.** If the reviewer objects to a route inside a relay-logging task, the fallback is to print `relay events: no readable route from CI` and change nothing else — but that fails the epic's acceptance ("prints the lines it saw"), so the route is the fix, not an optional extra. It is five lines plus one dep, not a surface.

## Out of scope

- No `human-approval` default-branch job; the visibility comes from task C's merge reconciliation, not here.
- Logs stay in memory (`relay/observability.ts:44-58`); only events are persisted.
- The `not_human_approved` string in `relay/pipeline-wake.ts:102`.
- The other four `dumpRelayEvents` `onTimeout` call sites.
- Any change to `src/integration/workflow-wait.ts`.
