---
title: "A merged spec or epic cannot lose its split: durable intent, replay, and a refusal to split twice"
status: "status::draft"
kind: epic
spec: steward-unsplit-epics
source_mr_iid: 68
split_from_mr_iid: 68
---
**What to build:** When a `kit::spec` or `kit::epic` merges, the task set it owes is recorded before anything is dispatched, retried until it exists, and visible while it is pending. A dispatch that throws leaves one MR note and a persisted unresolved intent instead of silence. A replay of a split that already happened is a no-op, so retrying can never mint a second task set.

**Blocked by:** None. The two tasks touch disjoint trees (`relay/` + `src/relay/` + the store vs. `src/tools/core/gitlab-actions.ts`) and can land in either order.

**Source:** `.slopkit/specs/steward-unsplit-epics/SPEC.md` (MR !68), Items 1, 3, 4, 5 and the tool-side guard from Item 2. The spec's "Item 2, steward `session_transcripts` error rate" is context only and is not planned here.

## Delivery shape

- Size: medium — one subsystem's merge path plus one tool guard, one durable table, one swept loop, no cross-repo half.
- Shape: epic + 2 tasks when this MR merges.
- Rationale: two MRs, because the tool-side guard is testable without the relay and the relay half is unsafe without it in the worst case. The intent resolves on the marker, not on the dispatched session, so the second task landing later still makes the first task's retries safe. Neither task is split further.

## Why this exists

`slopkit/agency!45` merged on 2026-10-14 with no task plan, no task MR, no `…-epic-split` session and no `.kit-split-epic-mr-45` marker; five days later its two P1 fixes are still unshipped. The merge handler awaited the split dispatch bare, so a throw escaped after GitLab had already been acked, and nothing recorded that a split was owed. The exact throw is unknown — the relay's `relay:` tee is an ephemeral dashboard that cleared on pod restart. That is itself the argument for persisting the intent.

## Planning pass 2026-10-20 — what the tree says

Read from `main` at `bc7db83`. Line numbers are starting points; re-locate before editing.

1. **The merge branches are still bare.** `relay/server.ts` handles `action === "merge"` from roughly `:1255`; the `kit::spec` branch (`await run({... mode: "split", reason: "mr_merged_spec" })`) and the `kit::epic` branch (`mode: "epic-split", reason: "mr_merged_epic"`) have no `try/catch`, while the `kit::docs` and documenter branches immediately below already do. That asymmetry is the bug. `run` is the local wrapper at `:1125`; it rejects with `MISSING_RUNTIME` when `ctx.dispatchDeps` is null — treat that as a failed attempt too, not as a reason to skip the intent.
2. **There is already a failure-note seam, and this spec deliberately keeps it narrow.** `DispatchDeps.notifyFailure` (`relay/dispatch.ts:305`), `notifyDispatchFailure` (`:528`), call sites on the throw path (`:1224`) and the create-ready timeout (`:776`, `:812`). But `shouldNotifyMissingReply` (`src/relay/wake-delivery.ts:59-64`) returns false for every non-`agent` wake, so a split dispatch that throws posts nothing today. The spec keeps that exemption for the *silent-wake detector* (a wake that ran and stayed quiet) and still requires a note for a split wake that **never started** — the note comes from the merge path, not from the detector. Do not widen `shouldNotifyMissingReply`; add the split-path note where the merge handler can see it.
3. **Notes need the role's PAT to be authored by that role.** `defaultPostRelayNote` already picks `KIT_TOKEN_<ROLE>` with a documenter fallback; the merge-path note must author as `kit-scaffolder`, i.e. re-use that poster through `deps.postMrNote` (`RelayDeps`, `relay/server.ts:72`) rather than `gitlabToken()` directly.
4. **The store is a small hand-written adapter set, not an ORM.** `src/subscriptions/store.ts` has two adapters behind one interface (`createSubscriptionStore(env, { jsonPath, poolFactory })`, Postgres when `FLUE_DATABASE_URL` / `DATABASE_URL` is set, else a JSON file) and a `CREATE TABLE IF NOT EXISTS` at open. A sibling table in the same Postgres database in the same file is the cheapest durable home; a new module that copies the adapter is the alternative. Either is fine — the spec asks for a **plain table, no queue**.
5. **The webhook is acked before dispatch.** `relay/server.ts` writes 204 *before* awaiting dispatch, so a throw cannot change the HTTP status — no test should assert one. Durability is the intent row, not a retry from GitLab.
6. **A sweeper has no scheduler in this process yet.** `relay/server.ts:1435` is a bare `createServer(...).listen(port, ...)`, and the only other `setInterval` in the relay is the dashboard's client-side poller (`relay/web.ts:257`). The loop therefore needs an explicit start seam (started from the `listen` callback, stoppable/clock-injectable for tests) — a background `setInterval` that unit tests cannot drive is the most likely way this ships untested. The dashboard's `GET /api/state` (`relay/server.ts:777`) and `renderRelayDashboard` (`relay/web.ts:119`) are where the pending rows surface.
7. **The marker is the only idempotency key.** `spec_split_to_plans` writes `.kit-split-mr-{iid}` / `.kit-split-epic-mr-{iid}` under `.slopkit/plans/` **after** the plan files (`src/tools/core/gitlab-actions.ts`, marker block around `:119-140`, gated on `KIT_AGENT_MODE` `split` / `epic-split` or a default-branch commit). `.slopkit/plans/` today holds `.kit-split-mr-11`, `-17`, `-57` and no `.kit-split-epic-mr-*` at all. Resolution of an intent is that file **on the target branch**, read through the GitLab API (`src/gitlab/client.ts:319` `getFile` returns `null` on 404) — never "the session exited 0".
8. **`!45` is not this epic's work.** It still needs splitting by hand (or by a `@kit-scaffolder` mention on that MR); the epic plan is deep enough to split without another planner pass. Do not fold the `!45` fixes or the manual split into these tasks.

## Suggested tasks (scaffolder: follow this, do not fan out)

### 1. The merge path records, retries, and reports a split it owes

**Spec Items 1, 3, 4, 5. Files:** `src/relay/split-intent.ts` (new) or a sibling table in `src/subscriptions/store.ts`, `relay/server.ts` (merge handler ~`:1255`, deps wiring ~`:1028`, `listen` ~`:1435`, `GET /api/state` ~`:777`), `relay/web.ts`, `relay/server.test.ts`, plus a sweeper test, `relay/README.md`, `AGENTS.md`.

- **Intent, insert-first.** One row per merged spec/epic: `project_id`, `mr_iid`, `mr_id`, `kind: spec|epic`, `target_branch`, `created_at`, `attempts`, `last_error`, `resolved_at`. Written before the `run(...)` call, in both merge branches. An intent for an MR that already has a marker should be inserted already resolved or not written at all — decide once and pin it.
- **`try/catch` per branch.** On a throw: record `last_error`, increment `attempts`, post exactly one MR note naming `kit-scaffolder` as the role, the reason, and that a retry is scheduled. Nothing posts twice for one failure. Reuse `deps.postMrNote` / `defaultPostRelayNote` so the note is authored as the scaffolder.
- **Sweeper.** A loop started next to the server's `listen` (injectable clock/sleep, stop on test teardown). Picks unresolved intents older than the delay (~5 min) with `attempts < 3`, re-dispatches the split through the same `run`/dispatch path, increments `attempts`, backs off between attempts, and marks `resolved_at` when the marker file is observed on the target branch via `gitlab.getFile`. Resolution does not require any tool call from the replayed session.
- **Abandoned.** After 3 attempts post one final note naming the MR and the intent, and leave `resolved_at` null so it stays visible. Log `relay: split pending` / `relay: split abandoned` per attempt.
- **Dashboard.** A pending-split row per unresolved intent — `renderRelayDashboard` (`relay/web.ts`) plus the `/api/state` payload — showing project, MR, kind, attempts and last error. It must read from the store, so a relay restart still lists the intent; log lines may vanish, the row may not.
- **Docs.** `relay/README.md`: merge fan-out is durable (intent, sweeper, abandoned state, the pending row) and a split failure is not covered by the silent-wake detector row in the existing "Which wakes expect a reply" table. `AGENTS.md`: one line under the merge-time split description.

**Acceptance:** a merged `kit::epic` whose dispatch throws leaves one role-named note and an unresolved intent visible on the dashboard after a restart; a split whose dispatch never ran resolves with no tool call once the marker appears and the sweeper runs; after 3 failed attempts the note says so and the intent stays unresolved; `npm run lint`, `npm run check:types`, `npm test` green.

### 2. The split tool refuses to split twice

**Spec Item 2 (tool-side guard). Files:** `src/tools/core/gitlab-actions.ts`, `src/tools/gitlab-actions.test.ts` (or wherever `splitToPlans` is unit-tested today), plus one line in the `AGENTS.md` split section if it is not already obvious from task 1's docs.

- **Read-before-write.** In `splitToPlans`, before writing plan files, read `.kit-split-epic-mr-{iid}` (or `.kit-split-mr-{iid}` in `split` mode) on the target branch. If it exists, return the existing plan list unchanged and write nothing — no files, no commit, no marker rewrite. Keep the existing `epic-split`-only marker guard; a tool call in another mode must still not write a marker.
- **Tests.** Marker present → no writes and no commit call, existing list returned. Marker absent → plans written and the marker committed. A second call with the same marker is a no-op. Pin the "read happens before write" order, since that ordering is the whole fix.

**Acceptance:** two splits with the same marker cannot both write plan files; the second is a no-op that reports what already exists.

## Out of scope

- Re-splitting `slopkit/agency!45`, or the `kit:ensure-identities` / `kit-memory!3` fixes it carries. Manual follow-up on that MR.
- The steward's `session_transcripts` error rate (SPEC Item 2 as recorded). Count failures per tool name before planning anything.
- `slopkit/rig` pipelines, the 20 `dev-agency/test-*` demo spec MRs, and `wait-relay-ready.sh`.
- Widening `shouldNotifyMissingReply` to split/epic-split wakes. The spec keeps that exemption.
- A general job queue, a durable event store, or replacing `/api/state`. One table and one loop.

## Files (starting points)

- `relay/server.ts` (merge handler ~`:1255`, `run` ~`:1125`, deps wiring ~`:1028`, `defaultPostRelayNote`, `GET /api/state` ~`:777`, `createServer(...).listen` ~`:1435`), `relay/server.test.ts`
- `relay/dispatch.ts` (`DispatchDeps.notifyFailure` `:305`, `notifyDispatchFailure` `:528`, throw path `:1224`, create-timeout `:776`/`:812`, dispatch error `:812`), `relay/dispatch.test.ts`
- `src/relay/wake-delivery.ts` (`shouldNotifyMissingReply`, `wakeMarker` — read, do not widen)
- `src/subscriptions/store.ts` (adapter shape + `CREATE TABLE IF NOT EXISTS`), `src/relay/split-intent.ts` (new, if split out)
- `src/gitlab/client.ts` (`getFile` `:319`, reads `null` on 404)
- `src/tools/core/gitlab-actions.ts` (`splitToPlans` `:88`, marker block ~`:119-140`), its test file
- `relay/web.ts` (`renderRelayDashboard` `:119`), `relay/observability.ts`
- `relay/README.md`, `AGENTS.md`

## Acceptance

- [ ] A merged `kit::epic` whose dispatch throws leaves exactly one MR note naming the role and the reason, and a persisted unresolved intent — not silence.
- [ ] A re-dispatch after a lost split produces the same task set exactly once, proven by a test where the marker already exists on the target branch.
- [ ] A split whose dispatch never ran resolves without any tool call once the sweeper finds it.
- [ ] Two splits with the same marker cannot both write plan files; the second is a no-op.
- [ ] The dashboard shows an unresolved intent per failed split, and the intent survives a relay restart.
- [ ] `npm run lint`, `npm run check:types`, and `npm test` stay green.

## Verify

- Unit: intent insert-before-dispatch for both merge branches; one note on a throwing dispatch; sweeper picks up an old unresolved intent, backs off, stops at 3 attempts and marks abandoned; resolution on marker-present; pending rows in the `/api/state` payload and the rendered dashboard; marker read-before-write with and without the file.
- Integration/manual (best effort): on a scratch project, merge a `kit::epic` with the runtime pointed at a bad URL and confirm one note plus an unresolved intent; restore the runtime, let the sweeper run, and confirm the task set appears once and the intent resolves.
- `npm run lint`, `npm run check:types`, `npm test`.

## Risks / open questions

- **The exact `!45` throw is still unknown.** The design does not depend on naming it — that is the point — but do not claim on the MR that a specific cause was fixed.
- **Sweeper ticks and pod restarts.** The loop lives in the relay process; a restart simply resumes from the table. Make sure a restart mid-attempt cannot double-increment in a way that abandons a healthy retry — increment on dispatch, not on tick.
- **Two encodings of "resolved".** A marker written by hand (or by an older session) also resolves the intent. That is intended: the marker is authoritative, the intent row is bookkeeping.
- **Marker read via the API costs one request per sweep tick per unresolved intent.** With ~11 merged epics a week and `attempts < 3`, that is negligible; do not build a cache.
- **The note and the dashboard can disagree** (note posted, store write failed, or vice versa). Prefer: store first, note second, and log a failed note rather than throwing — the intent row is the durable record.
