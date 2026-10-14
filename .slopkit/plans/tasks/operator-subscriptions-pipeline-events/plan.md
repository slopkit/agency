---
title: relay accepts pipeline events and prompts the subscribed session
status: "status::draft"
kind: task
parent: operator-subscriptions
spec: operator-agent
source_mr_iid: 41
split_from_mr_iid: 41
---
**Parent epic:** `operator-subscriptions` (MR !41). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M3 (source MR !36).

**Outcome:** a pipeline event on an enrolled project matches the stored subscriptions and prompts the operator session with a short factual line; an MR event matched by a subscription rides the existing MR path instead of dispatching a second session; an event the operator caused never re-prompts it.

**Blocked by:** !50 (the store and tools) — this task reads `src/subscriptions/store.ts`, which does
not exist on `main` yet. Do not start the relay branch before `!50` merges; the store and the
`matchSubscription` predicate are its contract.

Size: medium. Files: `src/gitlab/client.ts` (+ test), `src/cli/ensure-webhook.ts` (test only if it
asserts the body), `relay/server.ts`, `relay/server.test.ts`, `src/relay/types.ts` (one `JobMode`
value), and `src/runtime/session.ts` only if a prefix helper is missing.

## 1. Register the event — `src/gitlab/client.ts` (`ensureProjectWebhook`)

- Add `pipeline_events: true` to the body at the `push_events` block. The body is shared by the POST
  (create) and PUT (update) paths, so a re-run updates the row in place, exactly as the epic says.
- Assert it in `src/gitlab/client.test.ts` for **both** paths: the create POST body and the update
  PUT body. Two assertions, not one — a future refactor that builds the update body separately (e.g.
  a PATCH that omits untouched keys) would silently drop `pipeline_events` from existing hooks.
- `src/cli/ensure-webhook.ts` already logs `result.action` and `id`; touch it only if it grows a
  body-shape assertion. No flag, no new argument.
- **This is the half of the change that does not retroactively affect existing hooks.** See §5.

## 2. Decide on the handler, not in the loop — `relay/server.ts`

`handleAgentWebhook` today takes `object_kind` and returns `null` for anything it does not know, so
`pipeline` falls through and is ignored. Two ways to add the branch; take the first:

- **Preferred — a separate branch beside the agent branch**, the same place the `push` branch sits
  (before `resolveClient`/`handleAgentWebhook`, after the ack). It does not need `DispatchDeps`, the
  preflight, or the clone resolver, so it stays out of the agent handle entirely.
- Not preferred: widening `handleAgentWebhook`'s `ctx` with a store and a prompt. It drags the
  agent-path typing into a path that uses none of it.

Shape of the new branch:

```ts
if (kind === "pipeline" || kind === "merge_request") {
  res.writeHead(204).end();                       // ack first, same as push
  try {
    await routeSubscription(event, { projectId, subscriptions, promptOperator });
  } catch (error) { console.error(`relay: subscription … ${message}`); }
  if (kind === "pipeline") return;                // MR events fall through to the agent path
  // fall through: the existing merge_request branch keeps its behavior
}
```

Notes that keep this small:

- **Ack before the prompt**, and before the store read: the prompt is a runtime call like any other
  and four webhook timeouts in a row auto-disable the hook. Same comment style as the push branch.
- **`pipeline` returns; `merge_request` falls through.** With no subscription match the MR path
  behaves exactly as today, so every existing `merge_request` test stays green unchanged. Do not
  re-implement open/close/merge/update — reuse them.
- **Enrich, do not re-dispatch.** On a matched MR event, prepend the one "you are subscribed" line to
  the message the existing MR branch already builds (`MR !12 (update): …`). The clean way is to pass
  the subscription line into `handleAgentWebhook` via `ctx` as an optional `subscriptionLine?: string`
  and let the existing `run()` calls keep their behavior otherwise. If that touches more than a few
  lines, stop: a helper that returns the same `AgentWork[]` by **calling** the existing branch is
  acceptable, a duplicated dispatch table is not.
- **Exclude `action === "merge"` from the MR subscription path** with a comment. Merging an MR
  already wipes the MR-scoped sessions and starts the documenter; a subscription line on top of that
  prompts the operator about an object that is gone.

## 3. The seams on `RelayDeps` (tests must not need Postgres)

Add to `RelayDeps` in `relay/server.ts`, next to `ensureWebhook`:

```ts
/** Subscriptions for a project, for the subscription branch. */
readSubscriptions?: (opts: { projectId: string }) => Promise<Subscription[]>;
/** Prompt the operator's conversation session. Returns false when absent. */
promptOperator?: (opts: { session: string; prompt: string }) => Promise<boolean>;
```

- Defaults: `readSubscriptions` → the `!50` store (`listSubscriptionsForProject(projectId)`; use the
  exported name `!50` ships — read it, do not guess); `promptOperator` → `client.getByName(session)`;
  `null` → log `relay: subscription skipped session=<name> (not created)`, return `false`; else
  `client.prompt(existing, prompt)`, return `true`.
- The store is only consulted on those two kinds, and only one indexed query per event. The line is
  sent to the *matched subscription's* `ownerSession`.
- Keep the session/env resolution identical to the MR path: `resolveClient(env, deps)` is reused, not
  re-created. **Do not copy `dispatchAgentWork`.** It runs preflight, the cold-start hint, steward
  env, wipe, and the failure note — none of that applies to a subscription, and the preflight latch
  in particular would swallow the second prompt of a repeating pipeline event.

## 4. Guards at one call site

- **Bot actor:** `isBotUsername(event.user?.username)` → no prompt. Write the reason at the call
  site in one comment:
  `// Not redundant with the note path: a pipeline the operator pushed re-delivers with the operator as actor; prompting would loop it on its own work.`
- **Self-session:** skip when a subscription's `ownerSession` equals the actor's own session, when
  that is derivable. The bot guard already covers the shipped case (`kit-operator` matches
  `/^kit-[a-z0-9-]+$/`); do not build a second mechanism for a case with no payload field.
- **No session** → skip + log (above). Never create one from a subscription: a pipeline event has no
  conversation id, and inventing one breaks the `agency-operator-<conversationId>` contract.

## 5. Prompt text

```
Subscribed event:
Project: slopkit/agency (102)
Object: pipeline #1234
Status: failed
URL: https://gitlab.techtailors.net/slopkit/agency/-/pipelines/1234
Ref: main
You are subscribed to this object. Decide whether to act; you may ignore it.
```

- `Object:` is `pipeline #NNN` (`object_attributes.pipeline_id`, falling back to `id`) or `MR !12`.
- `Status:` is `object_attributes.status` (pipeline) / `object_attributes.action` (MR).
- A missing `Project`/`URL` prints `(unknown)` rather than is omitted, so the block keeps one shape.

## 6. `kit:ensure-webhook` re-run — the operator-visible step

`ensureProjectWebhook` only runs from the relay's delivery path. An **idle** project (no webhooks
arriving) keeps a hook row without `pipeline_events` until something else delivers, and a project
whose hook is only refreshed by CI sees it on the next default-branch pipeline in that project.
**After this merges, a human must run `kit:ensure-webhook` once in every enrolled project** — the MR
note for this task says so. No acceptance item depends on a hook that was never re-registered; every
test drives the handler with a payload and a fake store.

## 7. Tests — `relay/server.test.ts` (extend the existing harness)

The existing `postHook` helper takes `(event, deps)`; add `readSubscriptions` / `promptOperator` to
the deps it already passes. Cases:

1. `pipeline` + matching subscription → `204`, one operator prompt whose text contains the project,
   `pipeline #NNN`, the status, and the URL.
2. `pipeline` + no subscription → `204`, no prompt.
3. `pipeline` + subscription whose session is missing → `204`, no prompt, no `create` call, the skip
   is logged.
4. `pipeline` + `user.username = "kit-operator"` → `204`, no prompt (fails if the bot guard goes).
5. `pipeline` + `user.username = "alice"` → prompt (the guard is the actor, not the event kind).
6. `merge_request` `update` + subscription → the existing MR dispatch **and** the operator prompt,
   one dispatch table, and the MR session still only gets one prompt.
7. `merge_request` `merge` + subscription → no operator prompt.
8. `src/gitlab/client.test.ts`: `pipeline_events: true` in the create body and in the update body.

Integration (`tests/workflow.integration.ts`) is **not** extended here: a real pipeline plus a real
subscription row plus a real operator session is the epic's manual step, and the existing MR flow
must stay green. Say so in the MR note rather than half-building it.

## Acceptance

- [ ] `ensureProjectWebhook` sends `pipeline_events: true` on create **and** update; asserted twice.
- [ ] A `pipeline` event with a matching stored subscription prompts the operator's
      `ownerSession` with the §5 block; with no subscription, no prompt.
- [ ] Missing operator session → skip + log line, no `create`, `204` still returned.
- [ ] Bot actor → no prompt, in a test that fails if the guard is removed.
- [ ] A matched `merge_request` event rides the existing MR dispatch (one session per role) and adds
      the subscription line; it never dispatches a second session.
- [ ] No new copy of the dispatch/preflight/steward-env path; no `DispatchDeps` use on this branch.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Risks

- **Feedback loop.** The bot guard is the only thing between "watched pipeline" and "operator talks
  to itself". Test 4 exists for that; keep the reason comment at the call site.
- **Hook staleness (§6).** The feature looks broken in a project that was never re-registered.
- **Store API drift.** This plan names `readSubscriptions` and it is the developer's job to bind it
  to `!50`'s exported function; if `!50` shipped a different shape, bind to it and note the change
  in the MR rather than adding a shim.

**The MR must name the per-project `kit:ensure-webhook` re-run step** — an idle project's hook row
stays stale until then, and no acceptance item may depend on a hook that was never re-registered.
