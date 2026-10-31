---
title: "A merged spec or epic cannot lose its split: durable intent, replay, and a refusal to split twice"
status: "status::draft"
kind: epic
spec: steward-unsplit-epics
source_mr_iid: 68
split_from_mr_iid: 68
mr_iid: 70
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

Read from `main` at `bc7db83`, re-checked line by line for this plan. Line numbers are starting points; re-locate before editing.

1. **The merge branches are still bare.** `relay/server.ts:1256` opens `if (action === "merge")`; the `kit::spec` branch (`:1267` `await run({… mode: "split", reason: "mr_merged_spec" })`) and the `kit::epic` branch (`:1287` `mode: "epic-split", reason: "mr_merged_epic"`) have no `try/catch`, while the documenter branch below (`:1329`–`:1352`) already does. That asymmetry is the bug. `run` is the local wrapper at `:1125`; it rejects with `MISSING_RUNTIME` when `ctx.dispatchDeps` is null — treat that as a failed attempt too, not as a reason to skip the intent.
2. **The existing failure-note seam is real, and this spec deliberately keeps it narrow.** `DispatchDeps.notifyFailure` (`relay/dispatch.ts:305`), `notifyDispatchFailure` (`:528`, gated on `shouldNotifyMissingReply(work)` at `:535`, deduped by `notedFailureKeys` via `failureNoteKey`), call sites on the throw path (`:1224`) and the create-ready timeout (`:776`, `:812`). `shouldNotifyMissingReply` (`src/relay/wake-delivery.ts:59-64`) returns false for every non-`agent` wake, so a split dispatch that throws posts nothing today. Keep that exemption for the *silent-wake detector*; the split-path note is posted from the merge handler, not from `notifyDispatchFailure`.
3. **Notes must be authored as `kit-scaffolder`.** `defaultPostRelayNote` (`relay/server.ts:686`) already picks `KIT_TOKEN_<ROLE>` with a documenter fallback, and `RelayDeps.postMrNote` (`:72`, `role?: string`) is the injectable seam wired at `:1028`. That poster (and `deps.postMrNote` in tests) is what the merge-path note uses — not `gitlabToken()` directly. Note the documenter path's comment at `:1344` claims `dispatchAgentWork` already noted; it did not, and this plan's note is the one that does.
4. **The store is a small hand-written adapter set, not an ORM.** `src/subscriptions/store.ts` has `createSubscriptionStore(env, { jsonPath, poolFactory })` (`:274-288`, Postgres when `FLUE_DATABASE_URL` / `DATABASE_URL`, else JSON), `StoreResult<T> = {ok:true,value} | {ok:false,reason}`, `PoolLike` as a narrow two-method seam (`:37-43`), and `CREATE TABLE IF NOT EXISTS operator_subscriptions` run on **every** operation inside `withPool`. A sibling table in the same file, same shape, is the cheapest durable home; a new `src/relay/split-intent.ts` module with its own adapters is the alternative. Either is fine; pick one and say which in the task MR. Plain table, no queue.
5. **The webhook is acked before dispatch.** `relay/server.ts:1053-1058` writes 204 *before* the handler awaits the dispatch, so a throw cannot change the HTTP status — no test may assert one. Durability is the intent row, not a retry from GitLab.
6. **There is no scheduler in this process.** `relay/server.ts:1435` is a bare `createServer(createRelayHandler()).listen(port, …)`; the only other interval in the relay is the dashboard's client-side poller (`relay/web.ts`, `setInterval` in the inline script). The sweeper therefore needs an explicit start seam — a `startSplitSweeper(env, deps)`-style export called from the `listen` callback (and directly from tests), with injectable clock/sleep and a returned `stop()`. A bare module-level `setInterval` is the most likely way this ships untested.
7. **The dashboard is one render function plus one JSON endpoint.** `GET /api/state` (`relay/server.ts:777-793`) returns `{commit, runtimeUrl, sessions, events, logs}` and `/` renders `renderRelayDashboard(view)` (`relay/web.ts:119`) with `DashboardView` = those same fields. Both must gain the pending-split list; both must read it from the store (awaited on request), not from in-process state, or a restart erases the thing the row exists to show. `relay/server.test.ts:253` already covers the dashboard route.
8. **The marker is the only idempotency key.** `spec_split_to_plans` writes `.kit-split-mr-{iid}` / `.kit-split-epic-mr-{iid}` under `.slopkit/plans/` **after** the plan files (`src/tools/core/gitlab-actions.ts:88-160`; marker block `:119-140`; commit gate `:142-146`; it already calls `ctx.gitlab.getFile(rel, defaultBranch)` per written file for create-vs-update at `:153`). Markers exist for `.kit-split-mr-11/-17/-57`; none for any epic. Resolution of an intent is that file **on the target branch** read through `ctx.gitlab.getFile` (`src/gitlab/client.ts:319`, `null` on 404) — never "the session exited 0".
9. **The intent row cannot trust webhook labels on a sweep.** The merge event carries `labels` from the payload at dispatch time, but a re-dispatch minutes later should confirm with `getMergeRequest` (`src/gitlab/client.ts:117`) what the MR is now. Cheap, one call, only on sweep ticks that actually retry.
10. **`!45` is not this epic's work.** It still needs splitting by hand (or by a `@kit-scaffolder` mention on that MR); the epic plan is deep enough that no second planner pass is needed. Do not fold the `!45` fixes or the manual split into these tasks.

## Suggested tasks (scaffolder: follow this, do not fan out)

### 1. The merge path records, retries, and reports a split it owes

**Spec Items 1, 3, 4, 5. Files:** `src/relay/split-intent.ts` (new) *or* a sibling table in `src/subscriptions/store.ts`, `relay/server.ts` (merge handler `:1256-1310`, `RelayDeps` `:52`, handler wiring `:1028-1052`, `GET /api/state` `:777`, dashboard render `:797`, `listen` `:1435`), `relay/web.ts` (`DashboardView`, `renderRelayDashboard`), `relay/server.test.ts`, a sweeper test, `relay/README.md`, `AGENTS.md`.

- **Intent, insert-first.** One row per merged spec/epic: `project_id`, `mr_iid`, `mr_id`, `kind: spec|epic`, `target_branch`, `created_at`, `attempts`, `last_error`, `resolved_at`. Unique on `(project_id, mr_iid, kind)`. Written inside `if (action === "merge")` **before** the `run(...)` in both split branches, and before the `MISSING_RUNTIME` early return at `:1256` is allowed to swallow it — a missing runtime is a failed attempt, not a skip. Pin one rule for an intent whose MR already has a marker: insert it already resolved (preferred — it keeps the history) or do not write it at all. Say which in the task MR.
- **`try/catch` per branch.** On a throw: `last_error` set, `attempts` incremented, and exactly one MR note authored as `kit-scaffolder` through `deps.postMrNote` naming the role, the reason and that a retry is scheduled. Nothing posts twice for one failure — the sweeper's retry failure reuses the same "one note per attempt" rule, so a permanently broken runtime posts one note per attempt (3 total), not one per tick.
- **Sweeper.** `startSplitSweeper(...)` started from the `listen` callback, injectable clock/sleep/stop, safe to call twice. Each tick: unresolved intents with `resolved_at IS NULL`, `created_at` older than the delay (~5 min) and `attempts < 3`; for each, check the marker first (skip and resolve if present), confirm the MR kind with `getMergeRequest` when cheap, re-dispatch through the same `run`/`dispatchAgentWork` path, increment `attempts`, back off (e.g. 5 min → 15 min → 40 min) between attempts, and set `resolved_at` when the marker file is observed on the target branch. Resolution never requires a tool call from the replayed session.
- **Abandoned.** After 3 attempts, post one final note naming the MR and the intent and leave `resolved_at` null so it stays on the dashboard. Log `relay: split pending` per tick and `relay: split abandoned` once, at the cap.
- **Dashboard.** A pending-split row per unresolved intent, in `renderRelayDashboard` and in the `/api/state` payload, showing project, MR, kind, attempts and last error. It reads from the store on request, so a relay restart still lists it; log lines may vanish, the row may not. Store read failure renders an explicit "unavailable" line, never an empty list.
- **Docs.** `relay/README.md`: merge fan-out is durable (intent, sweeper, abandoned state, the pending row), and the "Which wakes expect a reply" table row at `:133` gains a sentence that a split wake's **non-start** note comes from the merge path, not the detector. `AGENTS.md`: one line under the merge-time split description at `:127`.

**Acceptance:** a merged `kit::epic` whose dispatch throws leaves one role-named note and an unresolved intent visible on the dashboard after a restart; a split whose dispatch never ran resolves with no tool call once the marker appears and the sweeper runs; after 3 failed attempts the note says so and the intent stays unresolved; a store whose DSN is down does not stop a merge from being acked; `npm run lint`, `npm run check:types`, `npm test` green.

### 2. The split tool refuses to split twice

**Spec Item 2 (tool-side guard). Files:** `src/tools/core/gitlab-actions.ts`, `src/tools/gitlab-actions.test.ts`, one line in the `AGENTS.md` split section.

- **Read-before-write.** In `splitToPlans`, before the first `writeFile` of a plan file, compute the marker name exactly as the existing block does (`.kit-split-epic-mr-{iid}` in `epic-split` mode, else `.kit-split-mr-{iid}`) and read it on the target branch with `ctx.gitlab.getFile`. If it exists, return early with `committed: false`, the existing list of planned paths (discovered by listing/reading what the marker records — the marker body already has `items=<n>`, so either extend it to record paths or return an empty list plus a `reason: "already split"`), and write nothing — no files, no commit, no marker rewrite. Keep the existing `epic-split`-only guard: a call in another mode must still not be the thing that writes a marker.
- **Tests.** Marker present → no `writeFile` under the plans tree and no `commitFiles` call, existing output returned. Marker absent → plans written and the marker committed (the two existing tests at `:113` and `:146` already cover the positive path and must keep passing). A second call with the same marker is a no-op. Pin the ordering explicitly (assert the `getFile` marker read happens before the first write), because that ordering is the whole fix.

**Acceptance:** two splits with the same marker cannot both write plan files; the second is a no-op that reports what already exists.

## Out of scope

- Re-splitting `slopkit/agency!45`, or the `kit:ensure-identities` / `kit-memory!3` fixes it carries. Manual follow-up on that MR.
- The steward's `session_transcripts` error rate (SPEC Item 2 as recorded). Count failures per tool name before planning anything.
- `slopkit/rig` pipelines, the 20 `dev-agency/test-*` demo spec MRs, `wait-relay-ready.sh`.
- Widening `shouldNotifyMissingReply` to split/epic-split wakes, and changing the documenter/wipe paths' note behaviour.
- A general job queue, a durable event store, or replacing `/api/state`. One table and one loop.

## Files (starting points)

- `relay/server.ts` (`action === "merge"` `:1256`, split branches `:1267`/`:1287`, documenter `try/catch` `:1329-1352`, `run` `:1125`, `RelayDeps` `:52`, `postMrNote` wiring `:1028`, `defaultPostRelayNote` `:686`, `GET /api/state` `:777`, dashboard render `:797`, `listen` `:1435`), `relay/server.test.ts` (`:904`, `:957` split-merges, `:253` dashboard)
- `relay/dispatch.ts` (`DispatchDeps.notifyFailure` `:305`, `notifyIfWakeStaysSilent` `:452`, `notifyDispatchFailure` `:528`, throw path `:1224`), `relay/dispatch.test.ts` — read, do not widen
- `src/relay/wake-delivery.ts` (`shouldNotifyMissingReply` `:59-64`) — read, do not widen
- `src/subscriptions/store.ts` (`StoreResult` `:19`, `PoolLike` `:37`, `CREATE_TABLE` `:50`, `withPool`, `createSubscriptionStore` `:274`) or `src/relay/split-intent.ts` (new)
- `src/gitlab/client.ts` (`getMergeRequest` `:117`, `getFile` `:319`)
- `src/tools/core/gitlab-actions.ts` (`splitToPlans` `:88`, marker block `:119-140`, commit gate `:142`), `src/tools/gitlab-actions.test.ts` (`:105-174`)
- `relay/web.ts` (`DashboardView`, `renderRelayDashboard` `:119`), `relay/observability.ts`
- `relay/README.md` (`:128-136` table, silent-wake section `:138+`), `AGENTS.md` (`:112`, `:127`)

## Acceptance

- [ ] A merged `kit::epic` whose dispatch throws leaves exactly one MR note naming the role and the reason, and a persisted unresolved intent — not silence.
- [ ] A re-dispatch after a lost split produces the same task set exactly once, proven by a test where the marker already exists on the target branch.
- [ ] A split whose dispatch never ran resolves without any tool call once the sweeper finds it.
- [ ] Two splits with the same marker cannot both write plan files; the second is a no-op.
- [ ] The dashboard shows an unresolved intent per failed split, and the intent survives a relay restart.
- [ ] `npm run lint`, `npm run check:types`, and `npm test` stay green.

## Verify

- Unit (`relay/server.test.ts`, reusing `mockRuntimeClient`): intent insert-before-dispatch for both merge branches; one note on a throwing dispatch, authored as `scaffolder`; `MISSING_RUNTIME` still recorded; sweeper picks up an old unresolved intent, resolves it on marker-present with no dispatch, backs off, stops at 3 attempts and marks abandoned; pending rows in the `/api/state` payload and in the rendered HTML, including from a store read that fails.
- Unit (`src/tools/gitlab-actions.test.ts`): marker read-before-write with and without the file; second call is a no-op; existing two tests unchanged.
- Integration/manual (best effort): on a scratch project, merge a `kit::epic` with the runtime pointed at a bad URL and confirm one note plus an unresolved intent; restore the runtime, let the sweeper run, and confirm the task set appears once and the intent resolves.
- `npm run lint`, `npm run check:types`, `npm test`.

## Risks / open questions

- **The exact `!45` throw is still unknown.** The design does not depend on naming it — that is the point — but do not claim on the MR that a specific cause was fixed.
- **Sweeper ticks and pod restarts.** The loop lives in the relay process; a restart resumes from the table. Increment `attempts` on dispatch, not on tick, so a restart mid-tick cannot abandon a healthy retry.
- **Two encodings of "resolved".** A marker written by hand (or by an older session) also resolves the intent. Intended: the marker is authoritative, the row is bookkeeping.
- **Marker read costs one request per sweep tick per unresolved intent.** With ~11 merged epics a week and `attempts < 3`, negligible; do not build a cache.
- **The note and the dashboard can disagree** (note posted, store write failed, or vice versa). Store first, note second, and log a failed note rather than throwing — the row is the durable record.
- **JSON-file store on a laptop.** The dev fallback writes `.slopkit/flue/*.json`; the sweeper must not start in tests that do not want it, which is why its start seam is explicit.
