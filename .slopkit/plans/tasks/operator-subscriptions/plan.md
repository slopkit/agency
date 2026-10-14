---
title: session_subscribe / session_unsubscribe — store and tools
status: "status::draft"
kind: task
parent: operator-subscriptions
spec: operator-agent
source_mr_iid: 41
split_from_mr_iid: 41
---
**Parent epic:** `operator-subscriptions` (MR !41). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M3 (source MR !36).

**Outcome:** the operator can register and clear a subscription (`session_subscribe` / `session_unsubscribe`) against a project and an object (`pipeline`, `mr`, or `all`), one store row per session + project + object + target, so a repeated subscribe is idempotent.

**Blocked by:** nothing hard — the store and tools are useful and unit-testable on their own.

Plan: `.slopkit/plans/tasks/operator-subscriptions/plan.md`

- `src/subscriptions/match.ts` (new): `matchSubscription`, pure, carries the tests — `pipeline` matches `object_kind === "pipeline"` on the same project (and pinned `ref`); `mr` matches `merge_request` (and pinned `mrIid`); `all` matches both and never `push` / `note` / `issue`.
- `src/subscriptions/store.ts` (new): Postgres when `FLUE_DATABASE_URL` / `DATABASE_URL` is set, else the dev JSON store under `.slopkit/flue/`; own table created on first use, unique on `(ownerSession, projectId, object, mrIid ?? 0, ref ?? "")`; an unreachable DSN returns `{ ok: false, reason }` and never a silent no-op.
- `src/tools/core/subscriptions.ts` (new): Flue-free bodies with the injected `StepRunner`; `ownerSession` from the session env, never an argument; factual output (`subscribed: slopkit/agency pipeline (id 12)` / `unsubscribed: 2`) and the store's error text on failure.
- `src/tools/types.ts`: `session.subscribe` / `session.unsubscribe`; `src/tools/acl.ts`: both names in the `operator` row **only**.
- `src/tools/opencode/session-subscribe.ts` / `session-unsubscribe.ts` (new adapters) + `tools."session-subscribe"` / `tools."session-unsubscribe"` on `layers/operator-kit` with the new kit file entry — the adapter set must equal the ACL row and stay `@flue`-free (existing guards).
- Session name + conversation id travel in the session env (`operatorCreateEnv`), so the tool never re-derives them; narrow the two `session.subscribe` negative assertions to `session.stop` (M4) rather than deleting them.

Do not build the relay routing (sibling task) or the operator prompt (sibling task).
