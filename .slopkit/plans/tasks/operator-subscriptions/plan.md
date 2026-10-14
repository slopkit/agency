# session_subscribe / session_unsubscribe — store and tools

> **For agentic workers:** The SlopKit Developer implements this plan on this MR. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** the operator can register and clear a subscription (`session_subscribe` /
`session_unsubscribe`) against a project and an object (`pipeline`, `mr`, or `all`), with one store
row per session + project + object + target so a repeated subscribe is idempotent.

**Architecture:** a pure `matchSubscription` function carries the matching rules and their tests; a
store owns persistence behind a small interface with two adapters (Postgres when a DSN is set, a dev
JSON file otherwise); Flue-free tool bodies under `src/tools/core/` do the work and return factual
strings; OpenCode adapters plus `layers/operator-kit` expose the two tools to the operator's session.

**Tech stack:** TypeScript (Node 26, `--experimental-strip-types`), `pg`, Vitest, Nix (the operator-kit
layer), OpenCode `tool({...})` adapters.

**Spec:** `.slopkit/specs/operator-agent/SPEC.md`, M3. Parent epic: `.slopkit/plans/epics/operator-subscriptions/plan.md`.

## Global constraints

- Flue-free: nothing under `src/tools/core/` may import `@flue/runtime`, directly or transitively. The
  guard test is `src/tools/opencode/adapters.test.ts` plus the core import discipline the other bodies
  follow. Adapters import the shared bodies through `@slopkit/agency/...`.
- No constructor parameter properties anywhere (Node strip-only turns them into a parse error, and
  `npm run lint` enforces it).
- The operator is **not** an `AgentRole`. Any mount condition on the new tools is
  `isToolAllowed(role, …)`, never `isAgentRole(role)`.
- `ownerSession` is never a tool argument. It comes from the session env (`KIT_SESSION_NAME`), so a
  session cannot subscribe another session or clear someone else's rows.
- An unreachable store returns `{ ok: false, reason }`. The tool surfaces the store's error text. No
  silent no-op.
- Do not build the relay routing (sibling task 2) or the operator prompt (sibling task 3). This MR
  touches no file under `relay/`.

## Files

- **Create** `src/subscriptions/types.ts` — the `Subscription`, `SubscriptionObject`, `SubscriptionEvent`
  types, and the row key helper.
- **Create** `src/subscriptions/match.ts` — `matchSubscription`, pure.
- **Create** `src/subscriptions/store.ts` — `createSubscriptionStore` (Postgres / JSON adapters).
- **Create** `src/subscriptions/store.test.ts`, `src/subscriptions/match.test.ts`.
- **Create** `src/tools/core/subscriptions.ts` — `sessionSubscribeTool`, `sessionUnsubscribeTool`.
- **Create** `src/tools/core/subscriptions.test.ts`.
- **Create** `src/tools/opencode/session-subscribe.ts`, `src/tools/opencode/session-unsubscribe.ts`.
- **Modify** `src/tools/types.ts` — add `session.subscribe`, `session.unsubscribe` to `ToolName`.
- **Modify** `src/tools/acl.ts` — add both names to the `operator` row only.
- **Modify** `src/tools/create-tools.ts` — mount both for the operator (`isToolAllowed` only).
- **Modify** `src/tools/acl.test.ts` — extend the operator list; narrow the `session.subscribe` negative.
- **Modify** `src/tools/opencode/adapters.test.ts` — narrow the `session-subscribe.ts` negative to
  `session-stop.ts`.
- **Modify** `src/runtime/operator-env.ts` + `src/runtime/operator-env.test.ts` — forward `KIT_SESSION_NAME`.
- **Modify** `layers/operator-kit/default.nix` — two `tools.*` entries and the new `files.".opencode/kit/…"`
  entries.

## Decisions (do not relitigate)

- **Own table, not the Flue ledger.** `session_transcripts` read the ledger and taught us its row shape
  moves with the Flue release. A subscription must be listable and removable by the session without a
  runtime restart, so it gets its own table written through the same DSN.
- **`ownerSession` from env.** `operatorCreateEnv` learns an `ownerSession` input and forwards it as
  `KIT_SESSION_NAME`. The tool reads that var. This task defines the contract; M2's entry point is what
  supplies the value. When the var is missing the tool returns an error string ("no session name in
  env"), it does not invent one.
- **JSON dev store under `.slopkit/flue/`.** Same directory `db.ts` uses for its SQLite fallback, so the
  dev artifacts sit together. One file, `subscriptions.json`.
- **Two adapters, one interface.** `SubscriptionStore` = `{ add, remove, list, listByProject }`, each
  returning `{ ok: true, … } | { ok: false, reason }`. Postgres and JSON implement it. The Postgres
  adapter opens its own small `Pool` (max 2, like `db.ts`) and closes it; the store never holds a pool
  across a tool call.

## Approach

### Task 1: types and the pure matcher

**Files:** create `src/subscriptions/types.ts`, `src/subscriptions/match.ts`,
`src/subscriptions/match.test.ts`.

**Produces (later tasks consume these exact names):**

```ts
// src/subscriptions/types.ts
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

/** The subset of a GitLab webhook this task needs. `object_kind` is a string. */
export type SubscriptionEvent = {
  object_kind: string;        // "pipeline" | "merge_request" | "push" | "note" | "issue" | …
  projectId: string;          // normalized to string by the caller
  mrIid?: number;             // set for merge_request events
  ref?: string;               // set for pipeline events
};

/** The unique-key tuple. `mrIid`/`ref` collapse to 0/"" so the DB unique index is flat. */
export function subscriptionKey(s: Pick<Subscription, "ownerSession" | "projectId" | "object" | "mrIid" | "ref">): string;
```

- [ ] **Step 1: write the matcher tests first.** `match.test.ts` is the truth table:

```ts
const pipeline = (over: Partial<Subscription> = {}): Subscription => ({
  ownerSession: "agency-operator-c1", conversationId: "c1", projectId: "42",
  object: "pipeline", createdAt: "2026-10-14T00:00:00Z", ...over,
});
const ev = (over: Partial<SubscriptionEvent>): SubscriptionEvent => ({
  object_kind: "pipeline", projectId: "42", ...over,
});

describe("matchSubscription", () => {
  it("matches a pipeline on the same project", () => {
    expect(matchSubscription(pipeline(), ev({}))).toBe(true);
  });
  it("ignores a pipeline on another project", () => {
    expect(matchSubscription(pipeline(), ev({ projectId: "99" }))).toBe(false);
  });
  it("honours a pinned pipeline ref", () => {
    const sub = pipeline({ ref: "main" });
    expect(matchSubscription(sub, ev({ ref: "main" }))).toBe(true);
    expect(matchSubscription(sub, ev({ ref: "release" }))).toBe(false);
    expect(matchSubscription(sub, ev({}))).toBe(false); // no ref in the event
  });
  it("a pipeline sub never matches a merge_request", () => {
    expect(matchSubscription(pipeline(), ev({ object_kind: "merge_request", mrIid: 12 }))).toBe(false);
  });
  it("matches an mr by iid and rejects the wrong iid", () => {
    const sub = pipeline({ object: "mr", mrIid: 12 });
    expect(matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 12 }))).toBe(true);
    expect(matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 13 }))).toBe(false);
  });
  it("an mr sub with no iid matches any mr on the project", () => {
    const sub = pipeline({ object: "mr" });
    expect(matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 7 }))).toBe(true);
  });
  it("all matches both kinds and never push/note/issue", () => {
    const sub = pipeline({ object: "all" });
    expect(matchSubscription(sub, ev({}))).toBe(true);
    expect(matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 1 }))).toBe(true);
    for (const kind of ["push", "note", "issue"]) {
      expect(matchSubscription(sub, ev({ object_kind: kind }))).toBe(false);
    }
  });
});
```

- [ ] **Step 2:** run `npx vitest run src/subscriptions/match.test.ts` and watch it fail (module missing).

- [ ] **Step 3: implement `types.ts` and `match.ts`.** `matchSubscription(sub, event)`:

```ts
export function matchSubscription(sub: Subscription, event: SubscriptionEvent): boolean {
  if (sub.projectId !== event.projectId) return false;
  const isPipeline = event.object_kind === "pipeline";
  const isMr = event.object_kind === "merge_request";
  if (!isPipeline && !isMr) return false;          // push/note/issue never match
  if (sub.object === "all") return true;
  if (sub.object === "pipeline") {
    if (!isPipeline) return false;
    return sub.ref === undefined ? true : sub.ref === event.ref;
  }
  // sub.object === "mr"
  if (!isMr) return false;
  return sub.mrIid === undefined ? true : sub.mrIid === event.mrIid;
}
```

`subscriptionKey` returns `` `${ownerSession}\u0000${projectId}\u0000${object}\u0000${mrIid ?? 0}\u0000${ref ?? ""}` ``.

- [ ] **Step 4:** rerun the test, all green. Commit.

### Task 2: the store

**Files:** create `src/subscriptions/store.ts`, `src/subscriptions/store.test.ts`.

**Produces:**

```ts
export type StoreResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export type SubscriptionStore = {
  add(sub: Subscription): Promise<StoreResult<{ created: boolean }>>;   // created=false when it already existed
  remove(key: Pick<Subscription, "ownerSession" | "projectId" | "object" | "mrIid" | "ref">)
    : Promise<StoreResult<{ removed: number }>>;
  list(ownerSession: string): Promise<StoreResult<Subscription[]>>;
  listByProject(projectId: string): Promise<StoreResult<Subscription[]>>;  // sibling task 2 reads this
  removeAll(ownerSession: string): Promise<StoreResult<{ removed: number }>>;
};

export function createSubscriptionStore(
  env?: NodeJS.ProcessEnv,
  opts?: { jsonPath?: string; poolFactory?: PoolFactory },  // seams for tests
): SubscriptionStore;
```

- Postgres path: `env.FLUE_DATABASE_URL || env.DATABASE_URL`. `CREATE TABLE IF NOT EXISTS
  operator_subscriptions (owner_session text, conversation_id text, project_id text, project_path text,
  object text, mr_iid integer NOT NULL DEFAULT 0, ref text NOT NULL DEFAULT '', created_at timestamptz
  NOT NULL DEFAULT now(), UNIQUE (owner_session, project_id, object, mr_iid, ref))`. `add` is
  `INSERT … ON CONFLICT DO NOTHING` and reports `created` from the rowcount. `remove` deletes on the
  full tuple. `list` is `WHERE owner_session = $1`.
- JSON path: read/write `.slopkit/flue/subscriptions.json` (`opts.jsonPath` overrides for tests). Shape:
  `{ "subscriptions": Subscription[] }`. `add` is idempotent by `subscriptionKey`; write through a
  temp file + rename so a crash does not truncate the store. Create the parent dir on first write.
- Both adapters wrap every operation: a thrown driver error becomes `{ ok: false, reason }` with the
  driver message. A missing/unreachable DSN is never treated as "no subscriptions".

- [ ] **Step 1: write tests** against the JSON adapter (no DB needed): add is idempotent (`created` true
      then false, `list` length 1), `remove` on the full tuple removes exactly one, `list` filters by
      owner, `removeAll` clears only that owner, and a read with a corrupt JSON file returns
      `{ ok: false }` rather than throwing. Use `opts.jsonPath` in a temp dir.
- [ ] **Step 2:** run them; fail.
- [ ] **Step 3:** implement the JSON adapter and the interface; green.
- [ ] **Step 4:** add a Postgres adapter test guarded by `describe.skipIf(!process.env.FLUE_DATABASE_URL)`
      that round-trips add/list/remove and asserts a second identical `add` reports `created: false`
      (the unique index is what makes idempotency real). If no DSN is present the test skips; the JSON
      tests are the always-on coverage, and the unique constraint is asserted against the real DB in CI
      when a DSN is available.
- [ ] **Step 5:** rerun, commit.

### Task 3: Flue-free tool bodies

**Files:** create `src/tools/core/subscriptions.ts`, `src/tools/core/subscriptions.test.ts`.

**Interfaces:**

- Consumes: `SubscriptionStore` from Task 2, `matchSubscription` not needed here, `StepRunner` from
  `src/tools/step.ts`, `ToolContext` from `src/tools/types.ts`, `assertAllowed` from
  `src/tools/core/acl.ts`.
- Produces: `sessionSubscribeTool(ctx, args, step)` and `sessionUnsubscribeTool(ctx, args, step)`, each
  returning a string.

Signatures:

```ts
export async function sessionSubscribeTool(
  ctx: ToolContext,
  data: { project: string; object: "mr" | "pipeline" | "all"; mrIid?: number; ref?: string },
  step: StepRunner,
): Promise<string>;

export async function sessionUnsubscribeTool(
  ctx: ToolContext,
  data: { project?: string; object?: "mr" | "pipeline" | "all"; mrIid?: number; ref?: string; all?: boolean },
  step: StepRunner,
): Promise<string>;
```

Behaviour:

- `assertAllowed(ctx, "session.subscribe")` / `"session.unsubscribe"` first (the shared `acl.ts` body guard;
  tool bodies elsewhere do the same).
- `const ownerSession = process.env.KIT_SESSION_NAME?.trim()`. Empty → return
  `"error: no session name in env (KIT_SESSION_NAME)"`.
- The tool takes the store from a module-level lazily-created instance so tests can inject one:
  `let store: SubscriptionStore | undefined; export function setSubscriptionStore(s: SubscriptionStore) { store = s; }`
  plus a `resetSubscriptionStore()` for tests. Default is `createSubscriptionStore()`.
- `session_subscribe` builds a `Subscription` (unknown `mrIid`/`ref` omitted), calls `store.add`, and
  returns `subscribed: slopkit/agency pipeline (id 12)` on `created: true` or
  `already subscribed: slopkit/agency pipeline (id 12)` on `created: false`. On `{ ok: false }` it
  returns `error: <reason>`.
- `session_unsubscribe` with `all: true` calls `removeAll(ownerSession)` → `unsubscribed: 2`. Otherwise
  it removes the exact tuple → `unsubscribed: 1` or `not subscribed: …`. On failure `error: <reason>`.
- `project` in the output text is the subscription's `project` (the caller passes a path or id; the tool
  echoes what was stored). Do not fetch GitLab to resolve a project path here; that is the sibling task's
  concern when it builds the prompt.
- The body wraps the store call in `step.do("session_subscribe", …)` so Flue/OpenCode share the seam.

- [ ] **Step 1: tests** with an in-memory fake `SubscriptionStore`: subscribe returns the factual string
      and stores one row; a second identical subscribe says `already subscribed`; missing
      `KIT_SESSION_NAME` returns the env error; `unsubscribe all` returns the count; a fake that returns
      `{ ok: false, reason: "boom" }` yields `error: boom`. Save/restore `process.env.KIT_SESSION_NAME`.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** green. **Step 5:** commit.

### Task 4: types, ACL, mount, adapters, layer

**Files:** `src/tools/types.ts`, `src/tools/acl.ts`, `src/tools/create-tools.ts`, `src/tools/acl.test.ts`,
`src/tools/opencode/session-subscribe.ts`, `src/tools/opencode/session-unsubscribe.ts`,
`src/tools/opencode/adapters.test.ts`, `layers/operator-kit/default.nix`,
`src/runtime/operator-env.ts`, `src/runtime/operator-env.test.ts`.

- [ ] **Step 1:** `ToolName` gains `"session.subscribe" | "session.unsubscribe"`.
- [ ] **Step 2:** `acl.ts` adds both to the `operator` row only. Update the comment that says the row is
      the contract for the adapters: it stays true, the row simply grows.
- [ ] **Step 3:** `create-tools.ts` mounts both when `isToolAllowed(role, "session.subscribe")`:
      `if (isToolAllowed(role, "session.subscribe")) tools.push(createSubscribeTool(bound));` and the
      matching unsubscribe. Add the Flue wrappers next to the others, or, if the Flue path should stay
      untouched (the operator never runs Flue), skip the wrapper and mount nothing here. **Decision:**
      keep `create-tools.ts` mounting out of this task. The operator reaches the tools through the
      OpenCode adapters; `createToolsForRole("operator", …)` is not a live path (see the `acl.ts`
      comment). Adding a Flue wrapper would create a second, untested path. The ACL row plus the
      adapters are the contract, and the ACL test proves it.
- [ ] **Step 4:** `session-subscribe.ts` / `session-unsubscribe.ts` mirror `memory-write.ts`:

```ts
import { tool } from "@opencode-ai/plugin";
import { sessionSubscribeTool } from "@slopkit/agency/tools/core/subscriptions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description: "Subscribe this session to a project's pipeline or merge-request events.",
  args: {
    project: tool.schema.string().describe("Project id or path, e.g. slopkit/agency"),
    object: tool.schema.enum(["mr", "pipeline", "all"]),
    mrIid: tool.schema.number().optional(),
    ref: tool.schema.string().optional(),
  },
  async execute(args) {
    return jsonResult(await sessionSubscribeTool(operatorContext(), args, noStep));
  },
});
```

(`session-unsubscribe.ts` adds `all: tool.schema.boolean().optional()` and calls
`sessionUnsubscribeTool`.)

- [ ] **Step 5:** `layers/operator-kit/default.nix`: add
      `tools."session-subscribe"` and `tools."session-unsubscribe"` with `rewriteTool ../../src/tools/opencode/<file>.ts`
      and descriptions; add `files.".opencode/kit/subscriptions/store.ts"`, `…/types.ts`, and
      `…/tools/core/subscriptions.ts` (the adapters' new transitive imports; `flake-checks` loads every
      adapter and fails if one is missing).
- [ ] **Step 6:** narrow the negatives. In `adapters.test.ts` the `session-subscribe.ts` negative is now
      wrong: change that test to assert only `session-stop.ts` is undeclared, and update its title. In
      `acl.test.ts` the operator list gains `session.subscribe`/`session.unsubscribe`; change the
      `session.stop`/`session.subscribe` negative test to keep only `session.stop` (M4).
- [ ] **Step 7:** `operator-env.ts`: add `ownerSession?: string` to the input object (or a second param)
      and forward `KIT_SESSION_NAME` when present. `operatorCreateEnv` must still return `undefined` when
      nothing else is available (`KIT_SESSION_NAME` alone is not enough to be useful, but forwarding it
      alongside the token is the point). Extend `operator-env.test.ts` with the mapping and the
      "session name alone → still undefined" case. **Decision on shape:** make it a second parameter,
      `operatorCreateEnv(env, opts?: { ownerSession?: string })`, so the env-var-only tests stay valid.
- [ ] **Step 8:** run `npm run check:types`, `npm test`, `npm run lint`. Commit.

## Acceptance

- [ ] `matchSubscription` matches `pipeline` on the same project (pinned `ref` honoured), `mr`
      (pinned `mrIid` honoured), `all` on both, and never `push` / `note` / `issue`. The truth table in
      `match.test.ts` covers each cell and the near-misses.
- [ ] `session_subscribe` stores exactly one row per `(session, project, object, mrIid ?? 0, ref ?? "")`;
      a second identical call reports `already subscribed` and `list` stays at one row.
- [ ] `ownerSession` is read from `KIT_SESSION_NAME`, never from an argument. A missing var returns an
      error string.
- [ ] An unreachable store returns `{ ok: false, reason }` and the tool returns `error: <reason>`. A
      second call never silently succeeds.
- [ ] The two tool names are in the `operator` ACL row and in no other row; the two adapters exist; the
      adapter set still equals the operator row (`adapters.test.ts`).
- [ ] `layers/operator-kit` declares both tools and every new `@slopkit/agency` file the adapters import.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass. No file under `relay/` changed.

## Verify

- Unit: the matcher truth table; JSON store idempotency, `remove` on the full tuple, `list`/`removeAll`
  scoping, the corrupt-file path; the tool output strings; the env-name-missing path; the ACL row and
  the adapter set.
- Postgres: the `describe.skipIf` round-trip in `store.test.ts` runs in CI when `FLUE_DATABASE_URL` is
  set and asserts the unique index makes a repeat `add` non-created.
- Package CI: `npm ci`, `npm run check:types`, `npm test`, `npm run lint`. `flake-checks` (in CI) loads
  every adapter, so a missing `files.".opencode/kit/…"` entry fails there rather than in a session.

## Out of scope

- The relay routing: `pipeline_events` in `ensureProjectWebhook`, the branch that prompts the session,
  the bot-actor guard, `todo/ensure-webhook` changes (sibling task 2).
- The operator prompt and the `docs/` paragraph (sibling task 3).
- `session_stop` and wider `session_transcripts` (M4).
- A subscription on `push`, `note` or `issue` events.
- Delivery guarantees. A subscription is a stored row; nothing is queued, retried, or deduped here.
- Resolving a project path to an id over the GitLab API. The tool stores what it is given; the relay
  path normalizes at match time.
