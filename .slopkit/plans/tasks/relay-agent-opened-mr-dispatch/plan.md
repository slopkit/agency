---
title: Relay dispatches agent-opened MRs, and reports dispatches that fail
status: "status::draft"
kind: task
parent: agent-lane-plumbing
spec: steward-lane-plumbing
source_mr_iid: 12
split_from_mr_iid: 12
mr_iid: 19
---
Parent epic: `agent-lane-plumbing` (MR !12). SPEC: `.slopkit/specs/steward-lane-plumbing/SPEC.md`, Items 1 and 4.

**Outcome:** an MR opened by a `kit-*` agent with dispatchable labels wakes the next lane role with no human label click, and a dispatch that cannot be delivered leaves a note on the MR naming the role and the reason instead of dying in a pod log.

**Files:** `relay/server.ts`, `relay/server.test.ts`, `relay/dispatch.ts`, `relay/dispatch.test.ts`, `src/integration/workflow-wait.ts`, `tests/workflow.integration.ts`.

## 1. Open branch — replace the protector/spec gate with an actor gate (`relay/server.ts:1143-1185`)

- actor = `(event.user as { username?: string })?.username`; return `null` (today's behaviour) when `!isKitAgentUsername(actor)` (`src/agents/identities.ts:248`).
- The guardian is `kit-guardian`, so `kit::protector` self-advance keeps working through the same path — leave a comment saying so, do not add a second branch.
- Then `if (!ctx.dispatchDeps) return missingRuntime();`, compute `resolveDispatchRoles({ labels })`, and return `{ dispatched: 0 }` when empty.
- **Skip the acting role**: drop the resolved role whose kit username equals `actor` (`roleFromKitUsername`, `src/dispatch/previous-agent.ts:9`). An agent that just opened an MR has already acted; without this a scaffolder-opened `kit::spec,status::draft` MR dispatches the scaffolder onto its own new MR.
- Keep the log line (`open ... roles=... (actor=...)`).
- Dispatch each remaining role with `message: \`MR !${mrIid} opened by ${actor}\``, `reason: "mr_opened"`, `mode: "agent"`.

## 2. Failure note — add the seam to `DispatchDeps` (`relay/dispatch.ts:168-180`)

- `notifyFailure?: (opts: { role: string; message: string }) => Promise<void>;`
- Wire it where `dispatchDeps` is built (`relay/server.ts:~537-545`) from `deps.postMrNote ?? ((opts) => defaultPostRelayNote(opts, env))`.
- Generalise `defaultPostDocumenterNote` (`relay/server.ts:~584`) into `defaultPostRelayNote`: take the role, prefer `env[\`KIT_TOKEN_${role.toUpperCase()}\`]` so the note is authored by the role that failed to start, fall back to `KIT_TOKEN_DOCUMENTER || gitlabToken(env)`.
- Post it from `relay/dispatch.ts` in two places: a `try/catch` around the create/prompt/`triggerWork` path in `dispatchAgentWork` (body `Dispatch to <role> failed: <message>`, then rethrow so the existing HTTP 500 stays), and `recoverIfCreateFails` at the create-ready timeout (`:292`) and around the recreate call. Wrap the note itself in `try/catch` and log — a note failure must not replace the real error.
- `mrIid` is on `work`, so the note needs no new plumbing.

## 3. Deadline dump — `pollUntil` (`src/integration/workflow-wait.ts:90,99`)

- Add `onTimeout?: (elapsedMs: number) => Promise<void> | void` to `PollUntilOpts` and call it just before the deadline `throw`. Keep the module free of GitLab I/O; the HTTP call belongs in the test.
- Unit test: an `onTimeout` spy fires once, before the throw, and a probe that succeeds does not call it.
- `tests/workflow.integration.ts`: give `waitFor` (`:213`) an optional `onTimeout` and pass one from the call sites that can stall (spec, split, task, tester waits) that GETs `${new URL(kitWebhookUrl()).origin}/api/state` (public, `relay/server.ts:667`) and prints the events where `String(e.projectId) === String(projectId)`, falling back to the last 10 when nothing matches. Best-effort: log and return on any fetch error.
- State one known limit in the MR body: `/api/state` returns the last 80 in-memory events and clears on pod restart; the durable artifact is the failure note, not the dump.

## 4. Integration flow (`tests/workflow.integration.ts`)

- Drop `kickKitStatusDispatch` at `:659` (split MR) and `:679` (task MR after epic split) — both MRs are agent-opened. Keep `:631` (spec MR opened by the test identity) so the kick path keeps coverage. The `waitForAgent(..., "planner")` after the split/task MR is then the end-to-end proof of this task.
- Reword `:594` to say the spec MR is opened by the test identity, so the relay stays silent and the kick adds `status::draft`; drop the wrong "relay ignores MR open" phrasing at `:150-156` and `:630`.

## Tests

- `relay/server.test.ts:956` (the `kit::protector` open case) posts an event with no `user`; under the actor gate it stops dispatching — add `user: { username: "kit-guardian" }`. Its labels still resolve to the planner, so the assertion holds. `:945` ("ignores MR open", `kit::spec`, no user) keeps passing as is.
- New cases: `open` by `kit-scaffolder` on `kit::task,status::draft` dispatches `agency-<project>-<iid>-planner`; `open` by a human (`alice`) on the same labels dispatches nothing; `open` by `kit-scaffolder` on `kit::spec,status::draft` dispatches nothing (self).

## Acceptance

- An MR opened by a `kit-*` agent with dispatchable labels wakes the mapped role with no human label click.
- The same labels opened by a human wake nobody; an agent opening an MR whose mapped role is its own wakes nobody.
- A dispatch that cannot be delivered leaves a note naming role and reason, on both the throw and the recover-timeout path.
- A deadline failure prints this project's relay events before throwing.
- `npm run check:types`, `npm test`, `npm run lint` pass.
