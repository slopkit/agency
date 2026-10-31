---
title: "A human merge reconciles human::approved, and an unapproved merge is logged"
status: "status::draft"
kind: task
parent: checks-that-read-back-what-they-claim
spec: steward-green-nightly-that-fails
source_mr_iid: 105
split_from_mr_iid: 105
mr_iid: 108
---
Spec: `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` item 4 (spec MR !99), narrowed by human decision 2 on the epic MR. Epic: `.slopkit/plans/epics/checks-that-read-back-what-they-claim/plan.md`, Task C. Rides the same deploy as the sibling relay task but is independent of it; if that deploy already happened, this is one restart.

**Outcome:** a person who removes the Approve step from the merge path no longer leaves the record silent. The merge webhook reads the MR's approvals and, when GitLab holds a human approval, writes `human::approved` as a label. When nobody approved, it does not invent one — it logs `relay: mr merged with no human approval project=… mr=!…`. That line is the number the spec wanted from a CI job, for free on the merge path.

**Files:** `relay/server.ts`, `relay/server.test.ts`.

**Size:** small. One branch of one handler plus one `describe` block of five cases. One deploy. No new tool, label, secret, ACL entry, or role.

## Context, as the code stands

Read from this checkout; line numbers are current, not the epic's.

- The approval branch (`relay/server.ts:1849-1904`) already does the whole mirror: it skips a bot actor (`:1858`), reads `approved_by` through `ctx.readApprovals ?? defaultReadApprovals` (`:1866-1867`, swallowing a read failure into `[]` at `:1869`), refuses a set with no human (`:1873`), writes through `ctx.setHumanApproval ?? defaultSetHumanApproval` (`:1880`), and logs `relay: approval mirrored approved=… actor=…`. `defaultSetHumanApproval` (`:836-849`) drops the label from the list, re-adds it, and writes the whole list back.
- The merge branch (`:1677`) holds the whole merge behaviour: the `missingRuntime()` guard at `:1678`, then `kit::spec` → scaffolder split, `kit::epic` → epic-split, `kit::docs` → wipe only, otherwise documenter-then-wipe, and `return { dispatched: n }`. It never reads approvals and never writes a label.
- `ctx.apiToken` is a plain `string` on the handler context (`:1481-1500`), filled from `gitlabToken(env)` at `:1153`. The `if (!ctx.apiToken)` guards elsewhere are type-narrowing against loose callers; on the webhook path it is non-empty. Reuse that shape rather than inventing one.
- The five merge cases exist in `relay/server.test.ts:894-1009` (`kit::spec`, warm scaffolder, `kit::epic`, documenter, `kit::docs`). **Every one of them posts a merge event with only `kit::*`/`status::*` labels**, so once the reconciliation lands they would all reach `defaultReadApprovals` and a real GitLab call. See the test note below — this is the part the scaffolder's sketch understates.
- `postHook` (`relay/server.test.ts:209-245`) already spreads `deps` into `createRelayHandler`, so an `approvalDeps`-shaped helper works verbatim on merge events.

## Change

### 1. A helper beside the approval branch, not inline in the merge branch

Add near `handleAgentWebhook` (private to `relay/server.ts`):

```ts
async function reconcileMergeApproval(
  ctx: { projectId: string; apiToken: string; readApprovals?: …; setHumanApproval?: … },
  args: { mrIid: number; labels: string[] },
): Promise<void>
```

Body, in this order:

1. `if (args.labels.includes(HUMAN.approved)) return;` — nothing to reconcile.
2. `const readApprovals = ctx.readApprovals ?? defaultReadApprovals;` `const setHumanApproval = ctx.setHumanApproval ?? defaultSetHumanApproval;`
3. `const approvedBy = await readApprovals({…}).catch(() => [] as string[]);` — same swallow as `:1869`. A failed read is *not* evidence of no approval, and it must not throw into the webhook.
4. `if (!approvedBy.some((name) => !isBotUsername(name))) { console.log("relay: mr merged with no human approval project=… mr=!…"); return; }` — no write, one line. This is the counted case.
5. `await setHumanApproval({ projectId, mrIid, labels, approved: true, token: ctx.apiToken });` then `console.log("relay: approval mirrored approved=true actor=(merge) project=… mr=!…")`, worded so the line is distinguishable from the Approve-button line at `:1888` — that line names a human actor, this one names the merge.

The whole call site is wrapped (`try { await reconcileMergeApproval(...) } catch (error) { console.error("relay: merge approval reconcile failed project=… mr=!…: <message>") }`), so a failed label write never becomes an error response to GitLab. The MR is already merged; GitLab would record a failed delivery and, after four, disable the hook.

### 2. Call it first in the merge branch, above the runtime guard

In `if (action === "merge")`, the very first two statements become: the guarded `await reconcileMergeApproval(ctx, { mrIid, labels })`, then `if (!ctx.dispatchDeps) return missingRuntime();`. Everything after is untouched: the split/documenter branching, the wipe order, `return { dispatched: n }`.

Why above the guard: the label is a record about a merge that already happened. A relay with no Rig configured still owes GitLab and the reader that record; the `missingRuntime()` return is about dispatch, which this step does not do.

Why first, not after: a slow or failed write must not delay the split/documenter wake, and a reconcile that somehow throws must not skip the wake — the `try`/`catch` guarantees that.

It does not re-dispatch. The merge wake is unchanged, and `hasKitOrStatusLabelChange` is not consulted on the `merge` action, so writing `human::approved` on an already-merged MR does not start a loop. The write does produce a `label_update` webhook; with the MR merged, `labels` now includes `human::approved`, which resolves no state role, so it dispatches nobody — the same shape as the existing `kit::docs`/documenter merges, which also leave their labels in place.

## Tests in `relay/server.test.ts`

New `describe("createRelayHandler — the merge reconciles the approval label")`, modelled on `approvalDeps` (`:2447-2470`): a `mirrored: Array<{approved: boolean; labels: string[]}>` collector plus a `deps` object with `readApprovals` and `setHumanApproval`. Keep it a local helper; the gate `describe` stays as it is.

Two things the tests must handle beyond the five cases:

- **The existing merge cases need a no-op approval dep.** Six tests already post `action: "merge"` through `postHook` and would reach `defaultReadApprovals` (a real GitLab call) once the reconcile runs: `:894`, `:913`, `:947`, `:967`, `:994`, `:1039-1090` ("does not post a failure note for a document-mode wake", which builds `createRelayHandler` directly). Add `readApprovals: async () => []` (and nothing else) to `postHook`'s default `deps` object at `:224-237` — one line, no assertion edits, and it reads as "these cases are about dispatch, not approvals". The directly-built handler at `:1039` gets the same one-line dep. Note it in the commit message so the reviewer does not read it as a test weaken.
- **The logged line.** Capture it with `vi.spyOn(console, "log").mockImplementation(() => {})` (the file already does this at `:1832`, and `vi.spyOn(console, "error")` at `:1635`) and assert the joined calls contain the substring `mr merged with no human approval`, not the whole line, so the format can grow. Restore the spy in the case.

The five cases, each posting an `action: "merge"` event for a `kit::task` MR (the documenter path — the cheapest branch):

1. no `human::approved`, `approved_by: ["wito"]` → `mirrored` has exactly one entry with `approved: true` carrying the event's labels; `triggered` still has the documenter session (assert presence, not call order).
2. `human::approved` already in the labels, `approved_by: ["wito"]` → `mirrored` empty.
3. `approved_by: []` → `mirrored` empty **and** the console log contains `mr merged with no human approval`.
4. `approved_by: ["kit-developer"]` → `mirrored` empty (a bot's approval is not a human's); no "no human approval" obligation either way, so don't assert it.
5. no `dispatchDeps` (build the handler directly with only the approval deps, no `client`), `approved_by: ["wito"]` → `mirrored` has one entry, and the handler returns `{ dispatched: 0, error: MISSING_RUNTIME }`-shaped logging — assert the write happened, not the status code. Since `postHook` always supplies a client, this case needs a direct `createRelayHandler(env, { readApprovals, setHumanApproval })` construction like `:1011`.

Optional sixth, cheap and worth it: `readApprovals` rejects → no write, no throw, the documenter wake still happens. That is the "failed read is not evidence of no approval" rule, and without it the `.catch(() => [])` is untested.

## Acceptance

- `npm test` green: the new merge `describe`, the existing five merge cases (now stubbed), and the approval-gate `describe` unchanged and still green — the helper must not change the button path.
- `npm run lint` / typecheck green (`RelayCtx`-shaped parameter, no new exported type needed).
- After the deploy, merge one MR by hand *without* pressing Approve: the merge webhook logs the merge-actor `approval mirrored approved=true` line and the MR shows `human::approved` in the GitLab UI. Then merge one where nobody approved: `relay: mr merged with no human approval`.
- A merge webhook that arrives while the relay has no GitLab token or a read that rejects still answers 204 — the log line, not the merge, is the only casualty.

## Risks

- **A failed label write must never turn a successful merge into an error response to GitLab.** Wrapped, logged, continue; the write happens before any `await run(...)`, so a failure cannot swallow the wake either.
- **The existing merge tests will start calling GitLab if the stub is not shared.** Not a production risk, but a red CI that looks like an unrelated flake. Stub `readApprovals` in `postHook`'s default deps.
- **Decision 2 is narrower than "always".** C records a human approval GitLab holds but the button did not. It does not fabricate one; the unapproved merge is logged so it can be counted. Do not add a label write, a comment, or a CI job for that case.
- **A label write on a merged MR is a second event.** It resolves no state role, so it dispatches nobody; if a future change makes `merge` consult `hasKitOrStatusLabelChange`, that loop becomes real — leave a one-line comment at the call site saying so.

## How to verify

1. `npm test` (the package suite; no deploy needed).
2. Read `relay/server.ts` `action === "merge"` and confirm the reconcile call is the first statement and sits above `missingRuntime()`.
3. After deploy, the two hand-merges in Acceptance. Both lines are greppable in the relay console:
   `relay: approval mirrored approved=true` and `relay: mr merged with no human approval`.
4. If the sibling relay task has shipped its Postgres ring, the same two lines are readable from `/api/state.json` after the pod restarts; this task does not depend on that.

## Out of scope

- No `human-approval` CI job (epic B5).
- No change to the approval-button path, the merge gate reason string (`src/tools/core/gitlab-actions.ts`), or `relay/pipeline-wake.ts:102`.
- No backfill of `human::approved` on already-merged MRs.
