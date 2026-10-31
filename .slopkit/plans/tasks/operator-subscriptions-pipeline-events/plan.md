---
title: relay accepts pipeline events and prompts the subscribed session
status: "status::draft"
kind: task
parent: operator-subscriptions
spec: operator-agent
source_mr_iid: 41
split_from_mr_iid: 41
mr_iid: 51
---
**Parent epic:** `operator-subscriptions` (MR !41). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M3 (source MR !36).

**Outcome:** a pipeline event on an enrolled project matches the stored subscriptions and prompts the operator session with a short factual line; an MR event matched by a subscription rides the existing MR path instead of dispatching a second session; an event the operator caused never re-prompts it.

**Blocked by:** !50 (the store and tools) — this task reads `src/subscriptions/store.ts`, which does
not exist on `main` yet. Do not start the relay branch before `!50` merges; the store and the
`matchSubscription` predicate are its contract.

Size: medium. Files: `src/gitlab/client.ts` (+ test), `src/cli/ensure-webhook.ts` (test only if it
asserts the body), `relay/server.ts`, `relay/server.test.ts`, `src/relay/types.ts` (one `JobMode`
value), `src/runtime/session.ts` only if a prefix helper is missing, and the daily-refresh trio
`scripts/reconcile-project-hooks.ts` (+ test), `scripts/ensure-webhook-schedule.ts` (+ test),
`templates/gitlab-ci/agentic.yml` (§6).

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
- **`action === "merge"` is included, not excluded** (human decision, 2026-10-14: the operator works
  across repositories, so a merge it subscribed to is still worth a line even though the MR is gone).
  It rides the existing merge branch like any other MR event: one wipe/documenter path, plus the
  subscription line. Do not add a `merge` skip.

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

## 6. Retire the manual re-run — the hook refresh moves to the daily maintenance schedule

`ensureProjectWebhook` only runs when the relay handles a delivery, so an **idle** project keeps a
hook row without `pipeline_events` until something else arrives. Waiting on a human to run
`kit:ensure-webhook` per project leaves the feature quietly broken (human decision, 2026-10-14:
**change the ensure-webhook to run daily**).

Three small pieces. The first two are mirror images of the guardian's daily machinery — read
`scripts/ensure-guardian-schedule.ts` **in full** and mirror it (`kit:ensure-webhook-daily` in
`templates/gitlab-ci/agentic.yml` is the `kit:ensure-guardian-schedule` pattern; `kit:ensure-webhook`
stays the manual escape hatch).

1. **Enumerate the enrolled projects — `scripts/reconcile-project-hooks.ts` (new).** Enrollments are
   not recorded anywhere; they are the group projects wired to the relay. All three of these already
   exist in the tree: `CLEANUP_GROUP`/`CLEANUP_EXCLUDE` (`scripts/cleanup-projects.ts` — exact-path
   namespace resolve, archived filtering), the group-projects pagination in
   `scripts/ensure-agent-members.ts`, and the GitLab client factory (`createGitLabClient`). Reuse
   them; do not invent a config file or an enrolled-projects list.
   - For each project: `ensureProjectWebhook({ url: KIT_WEBHOOK_URL, token: GITLAB_WEBHOOK_TOKEN })`,
     so the PUT path in §1 refreshes the row and the new hook gets the secret (the relay rejects a
     tokenless delivery, and the CLI refuses to register one).
   - The scope: **the group's own projects, not `slopkit/dev-agency`'s generated `test-*` throwaways**
     — enroll every real project, skip the tests, exactly as the enrollment convention says.
   - Log one line per project (`hook updated id=… project=…` / `created` / `skipped (archived)`).
     Count failures and exit non-zero if any project failed; a partial sweep must not look like a
     clean run. Refuse to run without `KIT_WEBHOOK_URL` and the webhook secret rather than
     registering half of them.
2. **The daily cron — `scripts/ensure-webhook-schedule.ts` (new).** `ensure-guardian-schedule.ts` is
   the template down to the shape: `pipeline_schedules` on the **current CI project**, description
   `"Daily relay webhook refresh (kit:refresh-webhooks)"`, cron `0 5 * * *` (one hour before the
   guardian's `0 6 * * *`, no collision), `active: true`, `variables: [{ key: "KIT_RUN_WEBHOOK_REFRESH", value: "1" }]`,
   minus `GITLAB_HOST`. Reconcile like the guardian: reuse the matching schedule by description,
   PUT its variable, delete duplicates, `--dry-run` support. Unlike the guardian there is nothing
   per-project to bootstrap, so no per-project job and no per-project enroll step.
3. **The scheduled job — `templates/gitlab-ci/agentic.yml`.** A `kit:refresh-webhooks` job beside
   `kit:ensure-guardian-schedule`, on the child-project template (the cron lives in each enrolled
   project, which is where the `KIT_WEBHOOK_URL` and `GITLAB_WEBHOOK_TOKEN` CI vars already are).
   Rule: `if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_WEBHOOK_REFRESH == "1"`, plus a manual
   rule on the default branch gated `when: never` for schedules. `allow_failure: false` — a nightly
   refresh that silently stops running is the exact failure this replaces. The gate var is what keeps
   the maintenance and guardian schedules from also firing it.
4. **`kit:ensure-webhook` itself is unchanged.** It is the manual one-project escape hatch and the
   integration test's step (`tests/workflow.integration.ts:504` shells out to it). Leave its
   `--project-id=` and `when: manual` alone.
5. **Reconciliation is the operator-visible step now.** After this merges, a human runs
   `kit:ensure-webhook-daily` once per enrolled project (in `slopkit/agency` for the reference
   cron) to create the cron. That is one command for the whole group project, not one per project —
   and the same shape as `kit:ensure-guardian-schedule`. The MR note names it, and it is the only
   manual step left.

**Scope check.** This is one script that loops projects it already knows how to find, one schedule
script that is a copy of an existing one, and two job blocks. It does not add an enrollment registry,
does not touch `kit:ensure-webhook`, and does not add a CI variable to any child project beyond the
one gate var the cron sets on itself. If you would rather ship §1–§5 alone and split the daily
refresh into its own task, say so — the relay branch and its tests do not depend on §6.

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
7. `merge_request` `merge` + subscription → the existing wipe/documenter dispatch **and** the
   operator prompt (§2: merge is included, not excluded).
8. `src/gitlab/client.test.ts`: `pipeline_events: true` in the create body and in the update body.
9. **`scripts/reconcile-project-hooks.test.ts` (new).** Keep the project selection and the per-project
   error accounting in exported pure functions (mirroring `guardianSchedulePayload` /
   `selectGuardianSchedules`): the group includes a real project and excludes `dev-agency/test-*` and
   an archived project; one failing `ensureProjectWebhook` still attempts the rest and makes the run
   exit non-zero. No live GitLab call — this is `tests/*.test.ts`, not the integration suite.
10. **`scripts/ensure-webhook-schedule.test.ts` (new).** `webhookSchedulePayload()` returns the gate
    var and the `0 5 * * *` cron; `selectWebhookSchedules()` keeps the first and reports duplicates —
    the same cases `ensure-guardian-schedule` is covered by (check its test first and mirror it).

Integration (`tests/workflow.integration.ts`) is **not** extended here: a real pipeline plus a real
subscription row plus a real operator session is the epic's manual step, and the existing MR flow
must stay green. Its `[2b]` step already exercises `ensure-webhook` on the child; assert
`pipeline_events === true` next to the existing `push_events` assertion (`:527-535`) so the flag is
proven on a real hook, and say in the MR note that the operator prompt itself stays manual.

## Acceptance

- [ ] `ensureProjectWebhook` sends `pipeline_events: true` on create **and** update; asserted twice.
- [ ] A `pipeline` event with a matching stored subscription prompts the operator's
      `ownerSession` with the §5 block; with no subscription, no prompt.
- [ ] Missing operator session → skip + log line, no `create`, `204` still returned.
- [ ] Bot actor → no prompt, in a test that fails if the guard is removed.
- [ ] A matched `merge_request` event (including `action === "merge"`) rides the existing MR
      dispatch (one session per role) and adds the subscription line; never a second dispatcher.
- [ ] No new copy of the dispatch/preflight/steward-env path; no `DispatchDeps` use on this branch.
- [ ] `scripts/reconcile-project-hooks.ts` refreshes every enrolled project's hook and exits
      non-zero when any project fails; `dev-agency` `test-*` projects are skipped.
- [ ] `scripts/ensure-webhook-schedule.ts` reconciles one daily cron carrying
      `KIT_RUN_WEBHOOK_REFRESH=1`, and `kit:refresh-webhooks` fires only on that gate.
- [ ] The integration suite asserts `pipeline_events` on the real child hook next to `push_events`.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Risks

- **Feedback loop.** The bot guard is the only thing between "watched pipeline" and "operator talks
  to itself". Test 4 exists for that; keep the reason comment at the call site.
- **Daily refresh silently stops.** A cron that quietly disappears or loses its gate var is worse
  than the manual step it replaced. `allow_failure: false`, the gate var asserted by the schedule
  test, and the per-project failure exit are the three guards; do not weaken them to make a run
  green.
- **Sweep breadth.** A daily loop over every project with a group token is a wider blast radius than
  the rest of the relay. Keep it to `ensureProjectWebhook` — no project writes, no membership, no
  variable changes — and keep the `dev-agency`/archived exclusions tested.
- **Store API drift.** This plan names `readSubscriptions` and it is the developer's job to bind it
  to `!50`'s exported function; if `!50` shipped a different shape, bind to it and note the change
  in the MR rather than adding a shim.

**The MR must name the bootstrap step for the daily refresh** — `kit:ensure-webhook-daily` run once
in `slopkit/agency` to create the cron, the same shape as `kit:ensure-guardian-schedule`. Until then
the hook rows stay stale and the feature looks broken in a project that was never refreshed.
