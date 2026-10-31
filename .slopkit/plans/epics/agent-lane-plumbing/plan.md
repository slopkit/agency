---
title: "Unstrand the agent lanes: dispatch agent-opened MRs, fix session GitLab, restore steward evidence and wiki rights"
status: "status::draft"
kind: epic
spec: steward-lane-plumbing
source_mr_iid: 11
split_from_mr_iid: 11
mr_iid: 12
---
# Unstrand the agent lanes: dispatch agent-opened MRs, fix session GitLab, restore steward evidence and wiki rights

**What to build:** An MR opened by an agent wakes the next role on its own, and a dispatch that
fails says so on the MR instead of dying in a pod log. A session running in that lane talks to
`gitlab.techtailors.net` rather than gitlab.com and can see the kit-memory group. The steward can
read its own per-session evidence from the Flue ledger and push its daily page to the wiki.

**Blocked by:** None. Can start immediately.

**Source:** `.slopkit/specs/steward-lane-plumbing/SPEC.md`, steward review 2026-10-08, Items 1-5.
`278eddd` (daily dispatch) and `03d5aa3` (memory group forwarded to daily lanes) already landed;
do not redo them.

## Delivery shape

- Size: medium
- Shape: epic + tasks (3 when this MR merges)
- Rationale: one repo and one outcome (agent lanes move on their own), five independently
  shippable fixes that do not need to land together. The three tasks below touch disjoint files
  except `relay/dispatch.ts`, where task 1 owns the failure-note path and task 2 owns
  `roleSessionEnv()` — land them in any order.

## Planning pass 2026-10-08 — what the plan needed

Checked against the tree at `dde612bb`. Five corrections and one split of ownership:

1. **The steward's compose fix is weaker than stated.** `layers/agency/default.nix` already
   declares `KIT_MEMORY_GROUP` (`:80`), it just has no `default`. Only that line is missing, plus
   the forwarding. And `agents/agency-steward/default.nix:10` is
   `[ layers.brave-search layers.gitlab ]` on top of `agents/role.nix:12`
   `[ layers.unslop layers.agency ]`, so the reorder alone may not flip the precedence — see
   "Risks". Treat forwarded env as the fix and the reorder as defense in depth, and prove the
   host in a real session before calling Item 2 done.
2. **`resolveCloneFromEnv` has the same inversion** (`relay/dispatch.ts:597-599`:
   `CI_API_V4_URL || https://${GITLAB_HOST}/api/v4`). Same rule, same fix, one line.
3. **`relay/server.test.ts:956`** (the `kit::protector` open case) posts an event with **no
   `user`**. Under the agent-actor gate it stops dispatching, so that test must gain the actor.
   `relay/server.test.ts:945` ("ignores MR open", `kit::spec`, no user) keeps passing as is.
4. **The failure note cannot live in `relay/server.ts` alone.** `postMrNote` is a server-context
   dependency (`relay/server.ts:60`, wired at `:853`), not a `DispatchDeps` field, and
   `recoverIfCreateFails` is a detached fire-and-forget task (`:517`) that no server caller sees.
   The note needs a hook on `DispatchDeps`.
5. **`src/integration/workflow-wait.ts` promises to stay free of I/O** ("Keep this module free of
   GitLab I/O so unit tests stay local", `:1-4`). Put a timeout hook in `pollUntil`, keep the HTTP
   call in the test.
6. **Integration kicks:** after task 1, `tests/workflow.integration.ts:659` (split MR) and `:679`
   (task MR after epic split) are redundant — both MRs are agent-opened. The kick at `:631`
   (spec MR opened by the test identity) stays, so the kick path keeps its coverage. Three spots
   mention "relay ignores MR open" (`:150-156`, `:594`, `:630`): only `:594`'s blanket claim is
   wrong; reword it, do not delete it.

## Suggested tasks (scaffolder: follow this, do not fan out)

### 1. Relay dispatches agent-opened MRs, and reports dispatches that fail

**Items 1 and 4. Files:** `relay/server.ts`, `relay/server.test.ts`, `relay/dispatch.ts`,
`relay/dispatch.test.ts`, `src/integration/workflow-wait.ts`, `tests/workflow.integration.ts`.

**1a. Open branch** — `relay/server.ts:1133-1160`.

Replace the `kit::protector`-only gate with an actor gate:

- actor = `(event.user as { username?: string })?.username`; return `null` (today's behavior) when
  `!isKitAgentUsername(actor)` (exported from `src/agents/identities.ts:248`). The guardian is
  `kit-guardian`, so `kit::protector` self-advance keeps working through the same path; leave a
  comment saying so instead of a second branch.
- then `if (!ctx.dispatchDeps) return missingRuntime();`, compute
  `resolveDispatchRoles({ labels })`, and return `{ dispatched: 0 }` when empty.
- **Skip the acting role**: drop the resolved role whose kit username equals `actor`
  (`roleFromKitUsername` from `src/dispatch/previous-agent.ts`). An agent that just opened an MR
  has already acted; without this, a scaffolder-opened `kit::spec,status::draft` MR dispatches the
  scaffolder onto its own new MR. Keep the log line (`open ... roles=... (actor=...)`).
- dispatch each remaining role with `message: \`MR !${mrIid} opened by ${actor}\``,
  `reason: "mr_opened"`, `mode: "agent"`.

**1b. Existing tests to update (verified):**

- `relay/server.test.ts:956` — add `user: { username: "kit-guardian" }` to the event, else the
  case stops dispatching. Its labels (`kit::task,kit::protector,status::draft`) still resolve to
  the planner, so the assertion holds.
- New cases: `open` by `kit-scaffolder` on `kit::task,status::draft` dispatches
  `agency-<project>-<iid>-planner`; `open` by a human (`alice`) on the same labels dispatches
  nothing; `open` by `kit-scaffolder` on `kit::spec,status::draft` dispatches nothing (self).

**1c. Failure note** — add the seam to `DispatchDeps` (`relay/dispatch.ts:168-180`):

- `notifyFailure?: (opts: { role: string; message: string }) => Promise<void>;`
- wire it where `dispatchDeps` is built (`relay/server.ts:537-545`) from
  `deps.postMrNote ?? ((opts) => defaultPostRelayNote(opts, env))`, and generalise
  `defaultPostDocumenterNote` (`relay/server.ts:584`) into `defaultPostRelayNote`: take the role,
  prefer `env[\`KIT_TOKEN_${role.toUpperCase()}\`]` so the note is authored by the role that
  failed to start, fall back to `KIT_TOKEN_DOCUMENTER || gitlabToken(env)`.
- post it from `relay/dispatch.ts` in two places: a `try/catch` around the
  create/prompt/`triggerWork` path in `dispatchAgentWork` (body
  `Dispatch to <role> failed: <message>`, then rethrow so the existing HTTP 500 stays), and
  `recoverIfCreateFails` at the create-ready timeout (`:292`) and around the recreate call.
  Wrap the note itself in `try/catch` and log — a note failure must not replace the real error.
- `mrIid` is on `work`, so the note needs no new plumbing.

**1d. Deadline dump** — `pollUntil` (`src/integration/workflow-wait.ts:90,99`):

- add `onTimeout?: (elapsedMs: number) => Promise<void> | void` to `PollUntilOpts` and call it
  just before the deadline `throw`. Unit test: an `onTimeout` spy fires once, before the throw,
  and a probe that succeeds does not call it.
- `tests/workflow.integration.ts`: give `waitFor` (`:213`) an optional `onTimeout` and pass one
  from the call sites that can stall (spec, split, task, tester waits) that GETs
  `${new URL(kitWebhookUrl()).origin}/api/state` (public, `relay/server.ts:667`) and prints the
  events where `String(e.projectId) === String(projectId)`, falling back to the last 10 when
  nothing matches. Keep it best-effort: log and return on any fetch error.
- Known limit worth one line in the MR body: `/api/state` returns the last 80 events from memory
  and clears on pod restart. The durable artifact is 1c's MR note, not the dump.

**1e. Integration flow:**

- drop `kickKitStatusDispatch` at `:659` and `:679`; keep `:631`. The `waitForAgent(..., "planner")`
  after the split/task MR is then the end-to-end proof of Item 1.
- reword `:594` to say the spec MR is opened by the test identity, so the relay stays silent and
  the kick adds `status::draft`; drop the "relay ignores MR open" phrasing at `:150-156` and
  `:630`.

**Acceptance:** an MR opened by a `kit-*` agent with dispatchable labels wakes the mapped role with
no human label click; the same labels opened by a human wake nobody; an agent opening an MR whose
mapped role is its own wakes nobody; a dispatch that cannot be delivered leaves a note naming role
and reason; a deadline failure prints this project's relay events before throwing.

### 2. Sessions resolve this GitLab instance and reach the memory group

**Item 2. Files:** `src/agents/shared.ts`, `src/memory/gitlab-api.ts`, `relay/dispatch.ts`,
`src/runtime/steward-env.ts`, `src/runtime/guardian-env.ts`, `layers/agency/default.nix`,
`agents/agency-steward/default.nix`, plus tests.

Two halves, both load-bearing: the resolvers must prefer the agency-owned host, and the session
must actually carry it. `CI_API_V4_URL=https://gitlab.com/api/v4` appears in a session from the
base layer; if `GITLAB_HOST` is also `gitlab.com` there, swapping the order alone changes nothing.

1. **Resolvers prefer `GITLAB_HOST`** — same shape in three places:
   `toolContextFromEnv` (`src/agents/shared.ts:192-197`), `memoryConfigFromEnv`
   (`src/memory/gitlab-api.ts:39-46`), and `resolveCloneFromEnv` (`relay/dispatch.ts:597-599`):

   ```ts
   const apiUrl = process.env.GITLAB_HOST
     ? `https://${process.env.GITLAB_HOST}/api/v4`
     : (process.env.CI_API_V4_URL || "https://gitlab.techtailors.net/api/v4");
   ```

   Safe in CI: `.gitlab-ci.yml` sets `GITLAB_HOST: gitlab.techtailors.net` (`:163`, `:256`,
   `:278`, `:295`) and both names the same instance.
2. **Session env carries the host and group.** `roleSessionEnv` (`relay/dispatch.ts:124-131`)
   currently returns only `GITLAB_TOKEN`. Forward `GITLAB_HOST`
   (`env.GITLAB_HOST || "gitlab.techtailors.net"`) and `KIT_MEMORY_GROUP` when resolvable, so
   trigger-path sessions do not depend on the layer's `contextEnv` mapping. Do the same in the
   daily-lane create envs (`stewardCreateEnv`, `src/runtime/steward-env.ts:21-30`, and its guardian
   twin), which today forward the group but not the host. That function's existing test asserts
   `toEqual({ GITLAB_TOKEN: <pat> })`-style shapes — update them.
3. **Layer.** `layers/agency/default.nix:80` already declares `KIT_MEMORY_GROUP`; add
   `default = "slopkit";` to that entry (not a secret, same shape as `GITLAB_HOST` at `:75`). In
   `agents/agency-steward/default.nix:10` put `layers.gitlab` first:
   `agent.compose = [ layers.gitlab layers.brave-search ];`. The flake check
   (`flake.nix:214-216`) uses `index`, so it does not pin the order.

**Tests:** a `toolContextFromEnv` case with
`{ GITLAB_HOST: "gitlab.techtailors.net", CI_API_V4_URL: "https://gitlab.com/api/v4" }` asserting
`https://gitlab.techtailors.net/api/v4`; the same pair for `memoryConfigFromEnv` and
`resolveCloneFromEnv`; `roleSessionEnv` and both daily create-env helpers return the host and
group alongside the token.

**Acceptance:** with `GITLAB_HOST` set and `CI_API_V4_URL=https://gitlab.com/api/v4` inherited,
all three resolvers return the self-hosted API URL; a steward session started by the relay and by
the daily job reports `GITLAB_HOST=gitlab.techtailors.net` and `KIT_MEMORY_GROUP=slopkit` in its
process env; `layers/agency/default.nix` gives `KIT_MEMORY_GROUP` a default.

**Proof, not inference:** before closing Item 2, dump the session env (`/proc/<flue pid>/environ`)
of one relay-triggered steward session and one daily steward session and paste the two
`GITLAB_HOST` values into the MR body. If a composed layer still injects `gitlab.com`, fall back to
setting the host on `agent.env`/the compose fork rather than trusting layer precedence, and say so
on the MR.

### 3. Steward evidence query and wiki write path

**Items 3 and 5. Files:** `src/tools/session-transcripts.ts` and its test,
`scripts/ensure-agent-identities.ts` and its test, `src/memory/repo.ts` (fallback only).

1. **Ledger SQL** — `SUBMISSIONS_SQL` (`src/tools/session-transcripts.ts:50-56`) compares the
   submissions ledger to a timestamp; the columns are epoch milliseconds in the installed Flue
   schema, which is why the tool reports
   `operator does not exist: bigint >= timestamp with time zone`:

   ```sql
   WHERE coalesce(settled_at, accepted_at) >= (extract(epoch from now()) * 1000)::bigint
                                             - $1::bigint * 86400000
   ```

   `$1` arrives as `String(opts.sinceDays)` (`:87`), which casts to `bigint` fine.
2. **Summary read** — `const at = row.last_at == null ? 0 : Number(row.last_at);`
   (`:92`), dropping the `new Date(String(...))` wrap that yields `NaN` for epoch-ms input.
3. **Tests** — `src/tools/session-transcripts.test.ts` fakes `last_at` as ISO strings (`:74`,
   `:113`), so the ms path is never exercised. Convert both fixtures to epoch ms
   (`Date.parse(...)` of the same instants) and keep the order/window assertions; add a case that
   mixes a null `last_at` with real values, and one assertion that `SUBMISSIONS_SQL` no longer
   contains `now() - (`.
4. **Wiki rights** — `accessForRole` (`scripts/ensure-agent-identities.ts:25-35`) gives the
   steward `"slopkit/kit-memory": 30`; make it `MAINTAINER` (`40`) and update the record in
   `scripts/ensure-agent-identities.test.ts:11`. The steward stays group Reporter everywhere else,
   so nothing else widens. The MR body must say that `kit:ensure-identities`
   (`.gitlab-ci.yml:290`, runs `scripts/ensure-agent-identities.ts`) is rerun manually on the
   default branch after merge — the change has no effect until then.
5. **Fallback only, do not build unless asked** — if the Developer or Reviewer judges the
   Developer level deliberate, the alternative is `src/memory/repo.ts`: on a protected-branch
   rejection from `git push origin HEAD:${branch}` (`commitAndPush`, `:124`), push
   `HEAD:refs/heads/kit-memory/<role>/<ts>` and open an MR, and say so in the tool output.
   Prefer the identity change; the fallback doubles the wiki write path.

**Acceptance:** `session_transcripts` returns rows against the installed BIGINT Flue schema, in
time order and inside the requested window, with a fixture that uses epoch ms; the steward's
`slopkit/kit-memory` level is `MAINTAINER` and pinned by a test; the rerun requirement is stated
on the MR.

## Out of scope

- `slopkit/agency!4` and any other label or auto-merge decision on an existing MR.
- Moving the lane handoff out of the relay; it stays the only dispatcher.
- Redoing `278eddd` (daily `work.context` dispatch) or `03d5aa3` (memory group on create).
- Widening any other `kit-*` identity's access.
- Replacing `/api/state` with a durable event store; the MR note is the durable part.

## Files (starting points)

- `relay/server.ts` (`:1133` open branch, `:584` note poster), `relay/server.test.ts`
- `relay/dispatch.ts` (`:124` `roleSessionEnv`, `:278` `recoverIfCreateFails`, `:336`
  `triggerWork`, `:597` `resolveCloneFromEnv`), `relay/dispatch.test.ts`
- `src/agents/shared.ts` (`toolContextFromEnv`), `src/memory/gitlab-api.ts`
  (`memoryConfigFromEnv`)
- `src/runtime/steward-env.ts`, `src/runtime/guardian-env.ts`
- `src/tools/session-transcripts.ts` and its test
- `scripts/ensure-agent-identities.ts` and its test, `src/memory/repo.ts` (fallback only)
- `layers/agency/default.nix`, `agents/agency-steward/default.nix`
- `src/integration/workflow-wait.ts`, `tests/workflow.integration.ts`

## Acceptance

- [ ] An MR opened by a `kit-*` agent with dispatchable labels wakes the mapped role with no
      human label click; a human-opened MR with the same labels does not; an agent opening an MR
      it would itself handle does not wake anyone.
- [ ] A dispatch that cannot be delivered leaves a note on the MR naming the role and the reason.
- [ ] An integration deadline failure prints this project/MR's relay events before it throws.
- [ ] With `GITLAB_HOST` set and `CI_API_V4_URL=https://gitlab.com/api/v4` inherited,
      `toolContextFromEnv()`, `memoryConfigFromEnv()` and `resolveCloneFromEnv()` return the
      self-hosted API URL.
- [ ] A steward session started by the relay and one started by the daily job both report
      `GITLAB_HOST=gitlab.techtailors.net`, and a steward session sees `KIT_MEMORY_GROUP` and
      posts GitLab-backed tool calls to `gitlab.techtailors.net`.
- [ ] `session_transcripts` returns rows against the installed BIGINT Flue schema, in time order
      and inside the requested window.
- [ ] The steward can push a memory page to `slopkit/kit-memory` `main` (or the tool opens an MR
      and says so). The identity level is pinned by a test, and the manual
      `kit:ensure-identities` rerun is recorded on the MR.
- [ ] `npm run check:types`, `npm test` and `npm run lint` pass.

## Verify

- Unit: the relay open branch (agent, human, self, protector), the failed-dispatch note on both
  the throw and the recover-timeout path, the three env resolvers, `roleSessionEnv` and the daily
  create envs, the transcript SQL and summary in epoch ms, and the identity access map.
- Integration: a freshly opened agent task MR gets picked up without a `kickKitStatusDispatch()`
  call (the split and task kicks at `tests/workflow.integration.ts:659,679` are gone); the spec MR
  kick at `:631` still works.
- Manual: the two session env dumps from task 2; `GET /projects/345/members/all` shows
  `kit-steward` at 40 on `slopkit/kit-memory` after the identity rerun.

## Risks / open questions

- **Layer precedence is unverified.** Nothing in this repo pins which composed layer wins for
  `GITLAB_HOST`, and the reorder at `agents/agency-steward/default.nix:10` may be a no-op if
  `[ layers.unslop layers.agency ]` from `agents/role.nix:12` is concatenated in front of it. The
  forwarded env (2.2) is the part that must work; the session dump is the gate for calling Item 2
  done.
- **`KIT_MEMORY_GROUP` default shadows the namespace.** `memoryGroupFromEnv`
  (`src/memory/gitlab-api.ts:29-37`) prefers `KIT_MEMORY_GROUP` over `CI_PROJECT_NAMESPACE`, so a
  layer default of `slopkit` overrides the child project's namespace for every role. All enrolled
  projects are under `slopkit`, so this is currently identical — but it is a behavior change for
  any future out-of-group project, worth one line in the MR body.
- **Double dispatch.** An agent that opens an MR and then adds a status label in a second API call
  produces two events. Opening with the full label set (as the scaffolder did for this epic) avoids
  it; if it happens, preflight's latch plus the 10-round budget contain it.
- **`/api/state` is ephemeral** (last 80 events, memory-only). The deadline dump helps the next red
  run only while the relay pod is up; the failure note is the durable signal.
- **Flue column types** were read from the steward's evidence, not asserted here: confirm
  `accepted_at` / `settled_at` are `BIGINT` against the installed `@flue/postgres` schema before
  writing the SQL, and add the regression assertion (3.3) so a schema change is caught.
