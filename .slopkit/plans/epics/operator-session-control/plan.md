---
title: "Operator session control: transcripts and stop"
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
mr_iid: 40
---
**What to build:** `session_transcripts` beyond the steward, plus a `session_stop` tool that aborts a run and wipes the session through the Rig runtime API.

**Blocked by:** Epic `operator-role` (M1) — it introduces the `operator` `KitRole`, the
`session.stop`/`session.transcripts` entries the ACL table needs, and `operatorCreateEnv`. Nothing
here can land before M1's role exists; this epic does not create the role.

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M4 (MR !36).

## Delivery shape

- Size: small-to-medium
- Shape: epic + tasks (at most 2 when this MR merges)
- Rationale: two independent, separately testable changes —
  1. **ACL move** (transcripts to the operator): a table edit plus a wiring check.
  2. **`session_stop`** (new tool + client factory): target resolution, self-refusal, abort+wipe.
- The ACL move is a prerequisite for the stop tool's *session* (the operator must be able to read a
  transcript to diagnose why it is stopping something), but the two can ship as separate tasks.

## Approach

### 1. `session_transcripts` moves from steward-only to shared

The tool already exists (`src/tools/session-transcripts.ts`) and is already wired in
`createToolsForRole` behind `isToolAllowed(role, "session.transcripts")`. Moving it "shared" is
**only** an ACL-table change once the operator role exists:

- `src/tools/acl.ts`: add `"session.transcripts"` to `ALLOWED.operator`. Keep it on `steward`.
  (M1 already declares `session.transcripts` in the operator's intended list — this confirms it.)
- The tool keeps its single DSN chain
  (`STEWARD_FLUE_DATABASE_URL || FLUE_DATABASE_URL || DATABASE_URL`) and its bounded window
  (`sinceDays` clamped 1–30, `maxSessions` clamped 1–100). Do **not** add a second DSN path or a
  per-role variant (the spec's "one DSN and its bounded window").
- The operator gets `FLUE_DATABASE_URL` from `operatorCreateEnv` (M1/M2), so no new env plumbing
  here. Note that in the plan; the stop task must not invent env forwarding.
- Test: extend `src/tools/acl.test.ts` with the operator case (allowed) and an explicit negative
  (e.g. `guardian`/`reviewer` still denied), plus a `createToolsForRole("operator", ctx)` mount
  assertion in the same file's style as the existing documenter/developer cases.

### 2. `session_stop` (new tool)

`src/tools/session-stop.ts` (new), modeled on `session-transcripts.ts`.

- **Runtime client factory.** The tool needs a `RuntimeApi`-shaped client
  (`getByName`/`list`/`delete` — the same structural type `relay/dispatch.ts` already uses). Do not
  import the concrete `RuntimeClient` into the tool: take a factory from the context so unit tests
  inject a mock. Add one field to `ToolContext` (`src/tools/types.ts`), e.g.
  `runtime?: SessionControlClient` — a narrow interface:
  ```ts
  type SessionControlClient = {
    list(): Promise<Array<{ id: string; name?: string; status: string }>>;
    delete(id: string): Promise<void>;
  };
  ```
  `getByName` is optional sugar over `list()`; a name lookup by prefix in `list()` avoids a second
  round-trip and keeps the type small. The agent module (`src/agents/operator.ts`, M1) supplies the
  real client when it builds the tool context; when it is absent the tool returns a clear
  `error: "runtime client not configured"` instead of throwing.
- **Target resolution.** Two input shapes, per the spec:
  - `sessionName: string` — exact name.
  - `projectId`, `mrIid`, `role` — build the name with `agencySessionName` (already imported in
    `relay/dispatch.ts` from `src/runtime/session.ts`), so the resolver and the dispatch path agree
    on the name. Reuse that helper; do not re-derive the string.
  - Resolve against `list()` by name; if the exact name is absent, match by the MR prefix
    (`agencySessionPrefix(projectId, mrIid)`) and require the `role` suffix to disambiguate. Zero
    matches → return `{ stopped: false, error: "no session <name>" }`; more than one → return the
    candidates and stop nothing (the operator disambiguates with a name).
- **Self-refusal.** Refuse when the resolved session is the caller's own: compare against the
  operator session name (`agency-operator-<conversationId>`, M2's helper) passed in the context
  (e.g. `ctx.selfSessionName`), and refuse a name that starts with the operator prefix
  (`agency-operator-`). Refusal is a returned error, not a throw.
- **Abort + wipe.** "Stop" = `delete(id)` (Rig's delete aborts the run and wipes the session — the
  same call `wipeMrSessions` and the steward pruner use). No separate stop API in
  `RuntimeApi`; if the runtime client exposes `stop`, prefer it and fall back to `delete`, but do
  not add a stop route that the relay does not already have.
- **Output.** Confirm the target by name: `{ stopped: true, name: "agency-<project>-<iid>-<developer>" }`
  (the spec's wording). Never write a `status::` label on another MR — the tool's authority is the
  token, not a state-machine edge; say so in the tool description.
- **No re-dispatch.** The tool stops only. Retry is the normal label-driven dispatch (relay
  recreates on the next event) or the operator prompting a fresh session. Document this in the tool
  description so the model does not try to "restart" inline.
- **ACL.** Add `"session.stop"` to `ToolName` (`src/tools/types.ts`), to `ALLOWED.operator`
  (`src/tools/acl.ts`), and wire it in `src/tools/create-tools.ts` behind
  `isToolAllowed(role, "session.stop")`. No other role gets it (steward has the read side only).

## Files (starting points)

- `src/tools/acl.ts` — add `session.transcripts` + `session.stop` to `ALLOWED.operator`.
- `src/tools/types.ts` — new `ToolName` `session.stop`; `SessionControlClient` + `runtime?`,
  `selfSessionName?` on `ToolContext`.
- `src/tools/session-stop.ts` (new) + `src/tools/session-stop.test.ts` (new).
- `src/tools/create-tools.ts` — mount the new tool.
- `src/tools/acl.test.ts`, `src/tools/session-transcripts.test.ts` — extend.
- `src/runtime/session.ts` — reuse `agencySessionName` / `agencySessionPrefix` (no change unless a
  small `isOperatorSessionName(name)` helper keeps the refusal logic in one place; add it there).

## Acceptance

- [ ] `session_stop` on a running session deletes it; the next label-driven dispatch creates it
      again (manual check on a real MR).
- [ ] `session_stop` refuses the operator's own session (and any `agency-operator-*` name).
- [ ] `session_stop` resolves both a bare name and `(projectId, mrIid, role)`, and reports the
      stopped name.
- [ ] `session_stop` never writes a `status::` label and never re-dispatches.
- [ ] `session_transcripts` is allowed for the operator and works in a session other than the
      steward's (DSN from `operatorCreateEnv`, bounded window unchanged).
- [ ] ACL test asserts the operator's exact tool list, including that no non-operator role gained
      `session.stop`.

## Verify

- Unit: `session_stop` target resolution (name + triple), prefix disambiguation, zero/many-match
  errors, self-refusal, "no runtime client" path. ACL table for `session.transcripts` +
  `session.stop`, and `createToolsForRole("operator")` mounts
  `session_transcripts` + `session_stop`.
- Manual: one real conversation where the operator reads a transcript, opens a draft `kit::spec`
  MR for the scaffolder to split, stops a deliberately stuck agent, then watches the next label
  event recreate it.

## Risks

- **Blocked by M1.** The operator `KitRole`, the `session.stop` ToolName namespace, and
  `operatorCreateEnv` come from the `operator-role` epic. If M1's ACL list differs, reconcile here
  rather than duplicating the table.
- **`ToolContext` growth.** The tool needs a runtime client that the current context does not
  carry. Keep it a narrow injected interface so `src/tools/*` never imports the concrete
  `RuntimeClient` (which would drag runtime-config into a pure tool and break unit tests). M1 owns
  supplying it in `src/agents/operator.ts`.
- **Name drift.** Resolution must reuse `agencySessionName`/`agencySessionPrefix`; a hand-built
  string that disagrees with the relay would stop the wrong (or no) session.
