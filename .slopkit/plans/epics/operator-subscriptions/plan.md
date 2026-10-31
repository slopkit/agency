---
title: "Operator subscriptions: MR and pipeline changes arrive as prompts"
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
mr_iid: 41
---
**What to build:** A `subscribe` tool that registers the session against a project + object, the relay learns to accept pipeline events and to route subscription hits back to the operator session as a prompt, and the operator's prompt explains the loop.

**Blocked by:** Epic `operator-session-lifecycle` (M2) — the operator role, its session name (`agency-operator-<conversationId>`) and its ACL must exist before anything here can be wired. Start only after M2's MR merges.

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M3 (MR !36).

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: the subscription loop is independently testable and independently useful once the operator session exists.

## Problem

Today the relay is MR-driven only. `handleAgentWebhook` (`relay/server.ts`) maps a webhook to a role via
`resolveDispatchRoles` and dispatches `agency-<project>-<iid>-<role>` sessions; `ensureProjectWebhook`
(`src/gitlab/client.ts:421`) registers `push_events`, `issues_events`, `merge_requests_events`,
`note_events` and **no** `pipeline_events`; `object_kind: "pipeline"` falls through `handleAgentWebhook`
and is ignored. There is no per-session subscription store of any kind and no path that prompts a session
because of something *other* than a label change, a mention, or an MR event on that session's own MR.

So the operator cannot answer "tell me when this pipeline goes red" — which is the whole of M3.

## Approach

Four pieces, each small. Nothing here assumes M2 shipped unmodified; it reads the operator session by name.

### 1. Subscription store — `src/subscriptions/store.ts` (new)

- `Subscription` = `{ ownerSession: string; conversationId: string; projectId: string; projectPath?: string; object: "mr" | "pipeline" | "all"; mrIid?: number; ref?: string; createdAt: string }`.
- One row per subscription, keyed `(ownerSession, projectId, object, mrIid ?? 0, ref ?? "")` so a repeated
  `session_subscribe` is idempotent rather than a duplicate prompt.
- `matchSubscription(sub, event)` is a **pure** function and carries the tests: `pipeline` matches
  `object_kind === "pipeline"` for the same `projectId` (and `ref` when the subscription pins one);
  `mr` matches `object_kind === "merge_request"` for the same project and, when `mrIid` is set, that iid
  only; `all` matches both, and never `push` / `note` / `issue`.
- Adapter mirrors `db.ts`: Postgres when `FLUE_DATABASE_URL` (or `DATABASE_URL`) is set, else a
  file-backed JSON store under `.slopkit/flue/subscriptions.json` for dev/tests. **Decision:** a separate
  table written through the same DSN the agent already has, *not* the Flue ledger — an operator session
  must be able to list and remove its subscriptions without a runtime restart, and `session_transcripts`
  showed the ledger's row shape changes with the Flue release while our own table does not.
- The table is created on first use (`CREATE TABLE IF NOT EXISTS`); a DSN that is present but unreachable
  returns `{ ok: false, reason }` and the tool says so. Never a silent no-op.

### 2. `session_subscribe` / `session_unsubscribe` tools — `src/tools/subscribe.ts` (new)

- `session_subscribe({ project, object, mrIid?, ref? })`, `session_unsubscribe({ project, object, mrIid?, ref? })`
  and `session_unsubscribe({ all: true })` to clear the session's own rows.
- Both are scoped to the calling session: `ownerSession` comes from the session's own name, never from an
  argument, so the operator cannot subscribe another session or unsubscribe someone else's rows.
- Output is factual and lists what is now stored (`subscribed: slopkit/agency pipeline (id 12)` /
  `unsubscribed: 2`). On a bad project id or an unreachable store the tool returns the error text — it does
  not throw into the run and it does not pretend to have subscribed.
- `ToolName` gains `session.subscribe` and `session.unsubscribe` in `src/tools/types.ts`; `operator` gets
  both in `src/tools/acl.ts`; `createToolsForRole` mounts them (they must work for `operator` even though
  `operator` is not an `AgentRole`, so the mount condition is `isToolAllowed(...)`, not `isAgentRole(...)`).
- Requires `KIT_OPERATOR_SESSION` exported into the session env; `operatorCreateEnv` passes it (M2's file).

### 3. Relay routes matching events to the operator — `relay/server.ts`, `relay/dispatch.ts`

- `ensureProjectWebhook` body gains `pipeline_events: true`; the existing PUT path means re-running is an
  update, not a duplicate.
- A new `pipeline_events` branch sits **beside** the agent branch in the handler, after the ack:
  read the stored subscriptions for `project.id`, `matchSubscription` each one, and for every match call
  `client.prompt(operatorSession, line)` via the existing `RuntimeApi.prompt`. If the operator session
  does not exist yet, `getByName` returns null → **skip and log** (`relay: subscription skipped
  session=… (not created)`); do not create a role session from a subscription, and do not error the
  delivery.
- The prompt is one short factual block — project, object (`pipeline #NNN` / `MR !12`), action/status,
  url, ref — then the standing line `You are subscribed to this object. Decide whether to act; you may
  ignore it.` Reuse the MR-update path rather than adding a second dispatcher: a subscription match on an
  MR event enriches the line the existing MR branch would have used; it never dispatches a second session.
- `pipeline` and `merge_request` events answer `204` before the prompt, same reason as the push path: the
  prompt can outlive GitLab's ~10s webhook timeout, and four timeouts auto-disable the hook.
- Dispatch stays fast: the store read is one indexed query; no preflight and no clone resolution on the
  subscription path.

### 4. Prompt + guard

- `src/agents/operator.ts` blurb and `sharedInstructionsForRole` explain the loop in the operator's own
  words: how a subscription arrives, that it may ignore one, how to stop a stuck agent and let
  re-dispatch retry it, and that it must say which project it is acting on before it acts.
- Feedback guard: reuse the relay's existing `isBotUsername` predicate (already covers `kit-*` and
  `*_bot*`). The subscription path refuses an event whose `user.username` is a bot — the operator's own
  push or status write must not re-prompt it. This is one predicate call on a path that already has the
  actor in hand; say so in a comment where it is applied so the next reader does not "restore" the prompt.

## Suggested tasks (scaffolder: follow this, do not fan out)

1. **Store + tools.** `src/subscriptions/store.ts` (+ `matchSubscription`, tests), the Postgres/JSON
   adapter, `src/tools/subscribe.ts`, `acl.ts`, `types.ts`, `create-tools.ts`, and a `ToolContext` field
   for the session name. No relay changes. Unit tests only.
2. **Relay routing.** `pipeline_events` in `ensureProjectWebhook`, the `pipeline_events` branch in
   `relay/server.ts`, the bot guard, and `RelayDeps` seams for the store and the prompt. `relay/server.test.ts`
   cases for match / no-match / missing-session / bot-actor. Update `src/cli/ensure-webhook.ts` and its test.
3. **Prompt + integration.** Operator blurb and shared instructions; one case in
   `tests/workflow.integration.ts` where a subscription hit prompts the operator session, with the
   existing MR flow still green.

Task 2 is not useful without task 1; task 3 needs 1 and 2. They ship as one epic.

## Out of scope

- `session_stop` and wider `session_transcripts` — that is M4.
- The operator role, identity, image and session name — that is M1/M2. This epic reads the name, it does
  not define it.
- A subscription on `push`, `note` or `issue` events.
- Delivery guarantees: a prompt is fire-and-forget like every other dispatch. No queue, no retry, no
  dedupe of same-status pipeline re-deliveries.
- The `gitlab-overlay/` UI. The chat surface stays the Rig session.

## Files (starting points)

- `src/subscriptions/store.ts`, `src/subscriptions/store.test.ts`, `src/subscriptions/match.ts` (new)
- `src/tools/subscribe.ts`, `src/tools/subscribe.test.ts` (new), `src/tools/acl.ts` (+ test),
  `src/tools/types.ts`, `src/tools/create-tools.ts`
- `relay/server.ts`, `relay/server.test.ts`, `relay/dispatch.ts` (`RelayDeps` seam + prompt helper)
- `src/gitlab/client.ts` (`ensureProjectWebhook`), `src/gitlab/client.test.ts`,
  `src/cli/ensure-webhook.ts` (+ test)
- `src/agents/operator.ts`, `src/agents/shared.ts` (`sharedInstructionsForRole`)
- `tests/workflow.integration.ts`

## Acceptance

- [ ] After subscribing to a project's pipeline events, a pipeline that finishes on that project prompts
      the operator session with the project, status and pipeline url.
- [ ] Subscribing to one MR prompts on that MR's updates and not on another MR's.
- [ ] An event the operator caused does not re-prompt it (asserted with a `kit-operator` actor in a relay test).
- [ ] `ensureProjectWebhook` registers `pipeline_events: true`; the plan names the re-run step.
- [ ] A subscription for a session that does not exist is skipped with a log line, not an error and not a
      freshly created session.
- [ ] `session_subscribe` reports store failure instead of silently "succeeding"; a second identical call
      does not double-store.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Verify

- Unit: `matchSubscription` truth table (object × project × mrIid × ref, and the near-misses `push`/`note`),
  store idempotency and the unreachable-DSN path, the tool output strings, the ACL row.
- Unit (relay): `pipeline_events` in the `ensureProjectWebhook` body; pipeline event → prompt with a
  stored subscription; no prompt without one; bot actor → no prompt; missing session → skip.
- Integration: extend `tests/workflow.integration.ts` with one case that a subscription hit prompts the
  operator session; keep the existing MR flow green.

## Risk to handle

- **Feedback loop.** A subscription that fires on the operator's own writes burns tokens forever. The fix
  is the relay-side bot-actor guard on the subscription path, and it needs a test that would fail if the
  guard were removed.
- **Quiet feature.** Pipeline events exist in GitLab, but the registered hook must be updated per project.
  `ensureProjectWebhook` runs on the next relay contact with that project (every webhook delivery calls
  it), yet the row in an idle project stays stale until then. Do not assume it happened: the MR note for
  this epic asks the human to run `kit:ensure-webhook` once per enrolled project, and no acceptance
  criterion may depend on a hook that was never re-registered.
- **Stale rows.** A wiped or renamed operator session leaves rows pointing at a session that no longer
  exists. The skip-and-log path keeps that harmless, and `session_unsubscribe({ all: true })` is the
  operator's own cleanup. Deleting rows on session wipe is a nice-to-have, not a criterion.
