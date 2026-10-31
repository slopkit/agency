---
mr_iid: 68
---

# A merged epic that loses its split stays lost: make merge fan-out durable, and un-strand `!45`

A merged `kit::epic` (or `kit::spec`) is dispatched to the scaffolder exactly once, with no `try/catch`
and no record that the split was ever owed. If the dispatch throws, the merge produces the task set
zero times and leaves no trace that it should have happened. `slopkit/agency!45` is that case: merged
2026-10-14 05:39, no task plan, no task MR, no `…-epic-split` session, no
`.kit-split-epic-mr-45` marker, and five days later its two P1 fixes are still unshipped.

This is the durable-execution gap: the webhook ack (the merge) is treated as the work (the task set).
The fix is a persisted intent plus a replay path keyed on the split marker the splitter already
writes — not a bigger `try/catch`.

## Evidence base

Read from `main` = `b446e80` (2026-10-18T13:06), which `GET https://relay.slopkit.dev/health`
reports as `ok b446e80681d3…` — the quoted code is what production runs.

- `relay/server.ts` merge handler: the `kit::spec` and `kit::epic` branches `await run(...)` bare.
  The documenter branch immediately below wraps its dispatch in `try/catch`. A throw from a split
  dispatch escapes `handleEvent` after the webhook was acknowledged.
- `relay/dispatch.ts:948-975`: preflight is bypassed for `mode === "split" | "epic-split"`, so no
  `kit-*`-note latch exists for fan-out either.
- `src/tools/core/gitlab-actions.ts:119-140`: the marker `.kit-split-epic-mr-{iid}` (or
  `.kit-split-mr-{iid}`) is written only *after* the plan files, and nothing reads it before writing.
- `.slopkit/plans/` holds `.kit-split-mr-11`, `-17`, `-57`; no `.kit-split-epic-mr-*` for any epic,
  including the three that split fine on 2026-10-14 (`!39` 05:15, `!41` 06:00, `!40` 06:29).
- Two throw-prone mechanics at the moment `!45` was lost: `epic-split` resolves its clone against the
  target branch (`src/relay/clone.ts:15-18`), racing the push that caused the merge; and that window
  overlaps the Gitaly 503 burst that `!67` / `3c7e538` were opened for. Neither touches merge
  dispatch. The exact throw is unknown — the relay's `relay:` tee is an ephemeral dashboard that
  cleared on pod restart. That is itself part of why the intent must be persisted.

## Scope and non-goals

The **mechanism** is Item 1. Item 2 is a recorded measurement, carried here only as context, not
planned.

Explicitly out of scope:

- The steward's `session_transcripts` error rate (Item 2). Recorded, not planned. If picked up, count
  failures per tool name first.
- `slopkit/rig` (10 red of its last 20 pipelines). Outside this project.
- The 20 `dev-agency/test-*` open "Demo Spec" spec MRs. `cleanup-projects` owns them; it only failed
  on the 503.
- `shouldNotifyMissingReply`'s exemption for split/epic-split (`src/relay/wake-delivery.ts:59-64`).
  It stays. That reasoning is right for a wake that ran and stayed quiet; this spec is about a wake
  that never started, whose note must come from the merge path.
- Re-restoring `kit:ensure-identities` to non-manual or touching `scripts/wait-relay-ready.sh`. Those
  are the stranded `!45` fixes, not this spec's subject; they ship as the `!45` task set.

## Proposed change

### 1. Persist the split intent before dispatching

Before the `run(...)` in both merge branches, write one row to the existing relay store
(`src/subscriptions/store.ts`, Postgres) or a sibling table: `(project_id, mr_iid, mr_id, kind:
spec|epic, target_branch, created_at, attempts, last_error, resolved_at)`. Insert-first, dispatch
second. `mr_merged_spec` / `mr_merged_epic` intents are exempt from the "acknowledged means done"
assumption by construction: the ack is the merge, the work is the task set.

A plain table, no queue. A sweeper loop in the relay is enough; there are 11 merged epics in a week.

### 2. The marker is the idempotency key, checked before the write

`spec_split_to_plans` gains a read-before-write: if `.kit-split-epic-mr-{iid}` already exists on the
target branch, it returns the existing plan list unchanged and writes nothing. Today the marker is
written *after* the plan files, so a crash between the two leaves plans without a marker — that
window is what a replay would duplicate through.

The tool may not write markers for epics that are not its own: today it writes markers only in
`KIT_AGENT_MODE` `split` / `epic-split`, and `gitlab-actions.ts:136-140` already has an
`epic-split` mode guard to keep.

### 3. The merge handler's `catch` leaves exactly one role-named note

Wrap both split dispatches in the documenter's `try/catch` shape. On a throw: mark the intent
`last_error`, increment `attempts`, and post one MR note naming the role, the reason, and that a
retry is scheduled. Nothing posts from the silence detector — see the scope note above.

### 4. A sweeper re-dispatches intents that are still unresolved

A loop in the relay (start from the same place the subscriptions loop starts) picks up unresolved
intents older than N minutes (~5) and with `attempts < 3`, re-dispatches the split, and marks the
intent `resolved_at` when a split for that MR is observed. Resolution is the marker file on the
target branch, not the dispatched session succeeding — a session can succeed and write nothing.

Backoff between attempts. After 3 attempts, post a final note naming the MR and the intent, then
leave it unresolved so it shows in the dashboard (rule 5). Retrying is safe because rule 2 makes the
marker authoritative.

### 5. Pending and abandoned intents are visible

Extend the ephemeral dashboard (`relay/web.ts`) with a pending-split row per unresolved intent, and
log a `relay: split pending` / `relay: split abandoned` line per attempt. Log lines still vanish on
pod restart; the intent row survives. That is the difference between "we lost it silently" and
"we know we lost it".

## Files

- `relay/server.ts` — merge handler, both split branches.
- `src/relay/split-intent.ts` (new) — intent store + sweeper, if not folded into
  `src/subscriptions/store.ts`.
- `relay/dispatch.ts` — intent lifecycle hooks if the dispatch layer is where the split is triggered.
- `src/tools/core/gitlab-actions.ts` — marker read-before-write.
- `relay/web.ts` — pending row.
- Tests: `relay/server.test.ts`, `src/tools/gitlab-actions.test.ts`, plus a sweeper test.
- Docs: `relay/README.md`, `AGENTS.md` (merge fan-out is durable).

## Acceptance

- [ ] A merged `kit::epic` whose dispatch throws leaves exactly one MR note naming the role and the
      reason, and a persisted unresolved intent — not silence.
- [ ] A re-dispatch after a lost split produces the same task set exactly once. Proven by a test
      where the marker already exists on the target branch.
- [ ] A split whose dispatch never ran resolves without any tool call once the sweeper finds it.
- [ ] Two splits with the same marker cannot both write plan files; the second is a no-op.
- [ ] The dashboard shows an unresolved intent per failed split, and the intent survives a relay
      restart.
- [ ] `npm run lint`, `npm run check:types`, and `npm test` stay green.

## Manual follow-up, not this MR

`slopkit/agency!45` still needs splitting. `@kit-scaffolder` on that MR will do it; the epic plan is
deep enough to split without another planner pass. It might be worth doing that by hand before Task 1
merges, so the mechanism fix is not also asked to be the batch fix.

`slopkit/kit-memory!3` is still open and wiki `main` still stops at `2026-10-09.md`; both are the
unshipped `!45` fixes and belong with them.

## Research

Webhooks arrive at least once, so the receiver must be idempotent and must not treat "acknowledged"
as "done" ([Webhook Retries and Idempotency](https://webhookrelay.com/blog/webhook-retries-and-idempotency/),
[Webhook Reliability](https://www.docsfordevs.com/blog/webhook-reliability-best-practices)).
A handler that must survive restarts needs a replay path, not a bare `await`
([Webhook Reliability 2026](https://www.digitalapplied.com/blog/webhook-reliability-idempotency-retries-engineering-reference-2026)).
Durable execution splits deterministic orchestration from non-deterministic agent steps and replays a
journal, skipping work already done — here, the marker is the journal entry
([Durable Execution for AI Agent Runtimes](https://zylos.ai/research/2026-04-24-durable-execution-agent-runtimes/)).
Orphaned work after a merge is a known multi-agent hazard, with bounded fan-out and an explicit
reprocess path per stage
([Multi-Agent Orchestration Patterns](https://www.glukhov.org/ai-systems/architecture/multi-agent-orchestration-patterns/)).
Anthropic says the same from the agent side: ground truth from the environment, recoverable
checkpoints over one long run
([Building Effective AI Agents](https://www.anthropic.com/engineering/building-effective-agents)).

## Delivery shape

- **Size:** medium — one subsystem's merge path plus one tool guard, one durable table, one swept
  loop, no cross-repo half.
- **Shape:** epic + 2 tasks when this MR merges.
- **Split:**
  1. **The merge handler stops losing splits.** Intent table, insert-before-dispatch, the `try/catch`
     that leaves exactly one role-named note, the sweeper with backoff and the abandoned state, the
     dashboard row, and the `relay/README.md` / `AGENTS.md` notes. One MR in `relay/` + `src/relay/` +
     `relay/web.ts` + the store.
  2. **The split tool refuses a duplicate split.** Marker read-before-write in `gitlab-actions.ts`,
     so a replay is a no-op even when Task 1 retries too eagerly. Small and independent of Task 1 by
     construction; if it lands second, Task 1's retries are still safe because the intent resolves on
     the marker, not the session.
- **Rationale:** two MRs, because the tool-side guard is testable without the relay and the relay
  half is useless without it in the worst case. Neither is split further.
