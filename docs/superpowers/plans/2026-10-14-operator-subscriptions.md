# Operator Subscriptions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `session_subscribe` tool registers the operator session against a project object (`mr`, `pipeline`, or `all`), the relay accepts pipeline webhooks and routes a matching event back as a prompt to that session, and the operator's standing instructions explain the loop.

**Architecture:** Subscriptions live in their own table on the DSN the operator session already has (`FLUE_DATABASE_URL`, with a file-backed store for dev). That is deliberate: a session must be able to list and remove its own rows without a runtime restart, and `session_transcripts` showed the Flue ledger's row shape moves with each release while our own table does not. `ensureProjectWebhook` gains `pipeline_events: true`. The relay's new branch sits beside the MR branch, reads the stored subscriptions for the project, and prompts the matched operator session through the same `RuntimeClient.prompt` path. There is no second dispatcher, and this path never creates a session.

**Tech Stack:** TypeScript (Node 26, `--experimental-strip-types`), Flue-free tool core plus OpenCode adapters, valibot, Postgres via `pg`, Nix flakes (Rig layers), Vitest.

**Spec:** `.slopkit/specs/operator-agent/SPEC.md`, M3 (source MR !36).

## Global Constraints

- Node 26, ES modules, TypeScript strip-only: **no constructor parameter properties** (`npm run lint` enforces it).
- The operator is a `KitRole`, not an `AgentRole`. It has no status-machine edges and is never returned by `labelDispatchRoles`/`roleFromLabels`.
- `ownerSession` comes from the calling session's own name, never from a tool argument.
- Do not declare `session.subscribe` / `session.unsubscribe` in `src/tools/types.ts` / `src/tools/acl.ts` from any task other than Task 2; the ACL test asserts the exact set, so an early name fails loudly instead of creeping in.
- A subscription hit prompts a session; it never creates one. A missing session is skipped and logged.
- The operator's side is documented once, in `layers/operator-kit/AGENTS.md`. Do not restate it here.
- Agency checks: `npm run check:types`, `npm run lint`, `npm test`.

---

## Phase 1: The subscription store and its tools

### Task 1: `matchSubscription` and the store adapter

**Files:**
- Create: `src/subscriptions/match.ts`, `src/subscriptions/store.ts` (+ `.test.ts` for each)

**Interfaces:**
- Produces: `matchSubscription(sub: Subscription, event: { object_kind?: string; project?: { id?: number | string }; ref?: string; object_attributes?: { iid?: number; ref?: string } }): boolean`; `Subscription`; `saveSubscription`, `listSubscriptionsForProject`, `listSubscriptionsForSession`, `removeSubscription`, `removeAllForSession`.
- Consumes: `FLUE_DATABASE_URL` / `DATABASE_URL` via the `pg` `Pool`, the same DSN `src/tools/core/session-transcripts.ts` reads.

- [ ] **Step 1: Write the failing match test** `src/subscriptions/match.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { matchSubscription, type Subscription } from "./match.ts";

const base: Subscription = {
  ownerSession: "agency-operator-abc", conversationId: "kit-operator-abc",
  projectId: "12", object: "pipeline", createdAt: "2026-10-14T00:00:00.000Z",
};
const pipeline = { object_kind: "pipeline", project: { id: 12 }, object_attributes: { ref: "main" } };
const mr = { object_kind: "merge_request", project: { id: 12 }, object_attributes: { iid: 9 } };

describe("matchSubscription", () => {
  it("matches a pipeline event on the same project", () => {
    expect(matchSubscription(base, pipeline)).toBe(true);
  });
  it("does not match another project", () => {
    expect(matchSubscription(base, { ...pipeline, project: { id: 99 } })).toBe(false);
  });
  it("pins the ref when the subscription names one", () => {
    const pinned = { ...base, ref: "release" };
    expect(matchSubscription(pinned, pipeline)).toBe(false);
    expect(matchSubscription(pinned, { ...pipeline, object_attributes: { ref: "release" } })).toBe(true);
  });
  it("matches only the named MR iid", () => {
    const sub = { ...base, object: "mr" as const, mrIid: 9 };
    expect(matchSubscription(sub, mr)).toBe(true);
    expect(matchSubscription(sub, { ...mr, object_attributes: { iid: 10 } })).toBe(false);
  });
  it("treats all as both objects and never push/note/issue", () => {
    const sub = { ...base, object: "all" as const };
    expect(matchSubscription(sub, pipeline)).toBe(true);
    expect(matchSubscription(sub, mr)).toBe(true);
    for (const kind of ["push", "note", "issue"]) {
      expect(matchSubscription(sub, { object_kind: kind, project: { id: 12 } })).toBe(false);
    }
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm test -- src/subscriptions/match.test.ts`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement** `src/subscriptions/match.ts`

```ts
export type SubscriptionObject = "mr" | "pipeline" | "all";

export type Subscription = {
  ownerSession: string;
  conversationId: string;
  projectId: string;
  projectPath?: string;
  object: SubscriptionObject;
  mrIid?: number;
  ref?: string;
  createdAt: string;
};

export type SubscriptionEvent = {
  object_kind?: string;
  project?: { id?: number | string };
  ref?: string;
  object_attributes?: { iid?: number; ref?: string };
};

function sameProject(sub: Subscription, event: SubscriptionEvent): boolean {
  return String(event.project?.id ?? "") === sub.projectId;
}

function eventRef(event: SubscriptionEvent): string {
  return event.object_attributes?.ref ?? event.ref ?? "";
}

export function matchSubscription(sub: Subscription, event: SubscriptionEvent): boolean {
  if (!sameProject(sub, event)) return false;
  const kind = event.object_kind;
  if (kind === "pipeline") {
    if (sub.object === "mr") return false;
    return sub.ref ? sub.ref === eventRef(event) : true;
  }
  if (kind === "merge_request") {
    if (sub.object === "pipeline") return false;
    if (sub.mrIid !== undefined) return sub.mrIid === event.object_attributes?.iid;
    return true;
  }
  return false;
}
```

- [ ] **Step 4: Write the store test** `src/subscriptions/store.test.ts`. Cover a repeated save (one row, not two), a list for a project (only that project's rows), and remove-all (the session's rows are gone). Back it with the file store under a temp dir so the test needs no database.

- [ ] **Step 5: Implement** `src/subscriptions/store.ts`. `SubscriptionStore` with a `PostgresSubscriptionStore` (`CREATE TABLE IF NOT EXISTS operator_subscriptions`, unique key `(owner_session, project_id, object, mr_iid, ref)`, `ON CONFLICT DO NOTHING`) and a `FileSubscriptionStore` writing `.slopkit/flue/subscriptions.json`. The factory picks Postgres when a DSN is set, else the file store; every method returns `{ ok: true, … } | { ok: false, reason }` and never throws into a run.

- [ ] **Step 6: Run tests and typecheck**

Run: `npm test -- src/subscriptions && npm run check:types`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/subscriptions
git commit -m "feat(subscriptions): match and store operator subscriptions"
```

### Task 2: `session_subscribe` / `session_unsubscribe` tools

**Files:**
- Create: `src/tools/subscribe.ts` (+ `.test.ts`), `src/tools/core/subscribe.ts`, `src/tools/opencode/subscribe.ts`, `src/tools/opencode/unsubscribe.ts`
- Modify: `src/tools/types.ts` (`session.subscribe`, `session.unsubscribe`), `src/tools/acl.ts` (operator row), `src/tools/create-tools.ts`, `layers/operator-kit/default.nix`, `src/runtime/operator-env.ts` (`KIT_OPERATOR_SESSION`)

**Interfaces:**
- Consumes: `matchSubscription`/store (Task 1), `ToolContext`.
- Produces: `session_subscribe({ project, object, mrIid?, ref? })` and `session_unsubscribe({ project?, object?, mrIid?, ref?, all? })`; `ToolContext.sessionName?: string`; `operatorCreateEnv` exporting `KIT_OPERATOR_SESSION`.

- [ ] **Step 1: Write the failing tool test. Subscribe writes one row for the calling session. A second identical call does not double-store. A bad project id returns the error text instead of throwing. Unsubscribe with `all: true` reports the count removed. No argument can name another session's rows.

- [ ] **Step 2: Run to verify failure** → `npm test -- src/tools/subscribe.test.ts`

- [ ] **Step 3: Implement** the Flue-free body in `src/tools/core/subscribe.ts` (owner session read from `ctx.sessionName`, store injected through `ToolContext` so tests use the file store), the Flue wrapper in `src/tools/subscribe.ts`, and the two adapters. Declare `tools."session-subscribe".source` / `tools."session-unsubscribe".source` on `layers/operator-kit` (the operator never composes `layers/agency`).

- [ ] **Step 4: Extend the ACL test** to assert the operator's exact set now includes `session.subscribe` / `session.unsubscribe`, and that the adapter set equals it (the guard test from `operator-tools-shared-core` is the precedent).

- [ ] **Step 5: Run tests and typecheck**

Run: `npm test -- src/tools && npm run check:types && npm run lint`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/tools src/runtime/operator-env.ts layers/operator-kit/default.nix
git commit -m "feat(operator): session_subscribe and session_unsubscribe tools"
```

---

## Phase 2: The relay routes matching events

### Task 3: `pipeline_events` on the project hook

**Files:**
- Modify: `src/gitlab/client.ts` (`ensureProjectWebhook`), `src/gitlab/client.test.ts`, `src/cli/ensure-webhook.ts` (+ test)

- [ ] **Step 1: Write the failing test. The PUT body from `ensureProjectWebhook` contains `pipeline_events: true` alongside the existing four flags.

- [ ] **Step 2: Run to verify failure** → `npm test -- src/gitlab/client.test.ts`

- [ ] **Step 3: Add** `pipeline_events: true` to the body. The existing PUT is an update, so re-running `kit:ensure-webhook` in a project is safe and idempotent.

- [ ] **Step 4: Run tests** → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/gitlab/client.ts src/gitlab/client.test.ts src/cli/ensure-webhook.ts
git commit -m "feat(gitlab): register pipeline_events on the project webhook"
```

### Task 4: The subscription branch in the relay

**Files:**
- Modify: `relay/server.ts`, `relay/dispatch.ts` (`RelayDeps` seam + prompt helper), `relay/server.test.ts`

**Interfaces:**
- Consumes: `matchSubscription`, the store (Task 1), `RuntimeApi.prompt`.
- Produces: a `handleSubscriptionEvent(event, deps)` path: ack `204` first, read the project's rows, prompt each matched session once, skip-and-log a missing session, and refuse a bot actor.

- [ ] **Step 1: Write the failing relay tests. A pipeline event with a stored subscription prompts `agency-operator-<conversationId>` with the project, status and pipeline url. No subscription means no prompt. No session means a skip log and no session created. An actor whose username matches `isBotUsername` (`kit-operator`) means no prompt. The bot case is the one that must fail if the guard is removed.

- [ ] **Step 2: Run to verify failure** → `npm test -- relay/server.test.ts`

- [ ] **Step 3: Implement** the branch beside the existing MR branch, after the ack. The prompt is one short factual block (project, object with `pipeline #NNN` or `MR !12`, action or status, url, ref) then the standing line `You are subscribed to this object. Decide whether to act; you may ignore it.` Reuse the MR-update prompt path rather than adding a second dispatcher. Add a comment on the bot-actor check so the next reader does not "restore" the prompt.

- [ ] **Step 4: Run tests** → `npm test -- relay && npm run check:types`

- [ ] **Step 5: Commit**

```bash
git add relay
git commit -m "feat(relay): route subscription hits to the operator session as a prompt"
```

---

## Phase 3: The operator's side and end-to-end coverage

### Task 5: Prompt text and the integration case

**Files:**
- Modify: `layers/operator-kit/AGENTS.md` (one `## Subscriptions` section), `tests/workflow.integration.ts`

**Note:** the operator is not a Flue agent. `agents/agency-operator/` composes `unslop gitlab opencode devenv operator-kit` and declares no `FLUE_AGENT_MODULE`. Its standing instructions are the layer's `AGENTS.md`, merged over the session root (`files."AGENTS.md" = { mergeable = true; }`). There is no `src/agents/operator.ts` and none is to be created for this.

- [ ] **Step 1: Add the section** in the operator's own voice. It covers: a subscription is a knock rather than a task; ignoring one is allowed; idle is the normal state; name the project and the object before acting; its own `kit-*` writes do not come back (the relay drops bot actors); and what it does about a stuck agent. Do not restructure the existing bullets.

- [ ] **Step 2: Extend** `tests/workflow.integration.ts` with one case where a subscription hit prompts the operator session, keeping the existing MR flow green.

- [ ] **Step 3: Run** `npm test` → PASS. Then one live check on a test project: run `kit:ensure-webhook` once so its hook carries `pipeline_events`, subscribe, and watch a pipeline finish.

- [ ] **Step 4: Commit**

```bash
git add layers/operator-kit/AGENTS.md tests/workflow.integration.ts
git commit -m "docs(operator): explain the subscription loop and cover it end to end"
```

---

## Risk to handle

- **Feedback loop.** A subscription that fires on the operator's own writes burns tokens forever. The relay-side bot-actor guard (Task 4) prevents that, and it needs the test that would fail if the guard were removed.
- **Quiet feature.** `ensureProjectWebhook` only updates a project's hook on the next relay contact with that project, so an idle project keeps a hook without `pipeline_events` until someone runs `kit:ensure-webhook` once in that project after Task 3 lands. Call this out in the MR note. No acceptance criterion may depend on a hook that was never re-registered.
- **Stale rows.** A wiped or renamed operator session leaves rows pointing at a session that no longer exists. Skip-and-log makes that harmless, and `session_unsubscribe({ all: true })` is the operator's own cleanup. Deleting rows on session wipe is out of scope, not a criterion.

## Out of scope

- `session_stop` and wider `session_transcripts`: M4.
- The operator role, identity, image, ACL row and session name: M1/M2. This epic reads the name, it does not define it.
- A subscription on `push`, `note` or `issue` events.
- Delivery guarantees: a prompt is fire-and-forget like every other dispatch. No queue, no retry, no dedupe of same-status pipeline re-deliveries.
- The `gitlab-overlay/` UI. The chat surface stays the Rig session.

**Operator-facing side:** `layers/operator-kit/AGENTS.md`.
