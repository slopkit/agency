---
title: Give the operator the full session-control tool surface (transcripts + stop adapters)
status: "status::draft"
kind: task
parent: operator-session-control
spec: operator-agent
source_mr_iid: 40
split_from_mr_iid: 40
---
Parent epic: `operator-session-control` (MR !40). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M4 (source MR !36).

**Outcome:** the operator can read any agent's Flue transcripts and stop a session, through the same adapter path as its other tools. `session_stop` aborts the run by deleting the session, refuses the operator's own session, and never re-dispatches.

**Blocked by:** task `operator-tools-shared-core` (same epic, `operator-role`). That task moves the tool bodies into the Flue-free `src/tools/core/`, adds `src/tools/step.ts` and the `src/tools/opencode/` adapters, and is where the layer `tools.<name>.source` wiring and the no-Flue guard test come from. This task builds on it; do not start before it merges.

## What already exists (verified against `main` at epic merge, !40)

- `src/tools/acl.ts` already puts `session.transcripts` in `ALLOWED.operator` (landed with `!43`). Only `session.stop` is missing.
- `src/tools/core/session-transcripts.ts` and the OpenCode adapter `src/tools/opencode/session-transcripts.ts` already exist and are declared on `layers/operator-kit` (`tools."session-transcripts"`, `files.".opencode/kit/tools/core/session-transcripts.ts"`). The transcripts ACL item is therefore already delivered; the acceptance line below is a re-check with a stated pass criterion, not new code.
- The operator never composes `layers/agency` and there is no `src/agents/operator.ts`. Its tools reach it only through `layers/operator-kit` `tools.<name>.source` adapters plus the `files.".opencode/kit/..."` mirror entries for their transitive imports.
- `relay/dispatch.ts` already declares the structural type the tool needs (`RuntimeApi`: `getByName`, `list`, `create`, `prompt`, `delete`, `trigger`). `relay/server.ts` builds it around `RuntimeClient.fromEnv(env)` — but `resolveClient` is **not exported** today.

## 1. `session_transcripts` for the operator — confirm, do not rebuild

If `!42` merged as planned, `src/tools/opencode/session-transcripts.ts` exists and the ACL row already allows it. Pass criteria:

- `src/tools/acl.test.ts` asserts `session.transcripts` in `toolsAllowedForRole("operator")` (the exact-set assertion already covers this; keep it green).
- `src/tools/opencode/adapters.test.ts` (the set-equality guard) passes with the transcripts adapter present.
- The single DSN chain (`STEWARD_FLUE_DATABASE_URL || FLUE_DATABASE_URL || DATABASE_URL`) and the bounded window (`sinceDays` 1–30, `maxSessions` 1–100) are unchanged. Do **not** add a per-role DSN path or a second variant.
- `FLUE_DATABASE_URL` reaches the operator session only through `operatorCreateEnv` (M2/M1, `src/runtime/operator-env.ts`). No layer change here, and in particular do not add `FLUE_DATABASE_URL` to `layers/operator-kit` — `flake.nix` asserts the operator-kit secretspec has no `FLUE_DATABASE_URL` (the operator composes no flue layer).

If any of those is false on the checkout you get, write the missing piece in this task rather than opening a new one.

## 2. `session_stop` — the one new tool

The body is plain TypeScript with **no** `@flue/runtime` import; the Flue-free rules and the `StepRunner` seam are `!42`'s. There is no steward or MR-role wrapper for this tool: it is operator-only, so it needs the core function, the adapter, the layer entries, and the ACL row — nothing in `src/tools/create-tools.ts`.

### 2a. Target resolution, reuse the name helpers

`src/runtime/session.ts` is already mirrored into the session kit (`files.".opencode/kit/runtime/session.ts"`), so the adapter's import chain stays Flue-free. Resolve by `list()` and exact name — do not hand-build a name string: the prefix helper has a `push-` branch that a naive `` `agency-${projectId}-${mrIid}-${role}` `` would miss.

- `sessionName: string` — exact match.
- `projectId`, `mrIid`, `role` — build with `agencySessionName(projectId, mrIid, role)`.

Ambiguity outcome (asserted in tests below):

- zero matches → `{ stopped: false, error: "no session <name>" }`;
- more than one match → `{ stopped: false, error: "multiple sessions ...", candidates: [names] }` and stop nothing;
- exactly one → stop it. Because the resolution is exact-name plus `agencySessionPrefix` matching, one match means one `list()` snapshot; there is no by-id race to reconcile. If you end up needing `getByName`, say so in the MR note instead of silently widening the interface.

### 2b. Self-refusal

The operator session is conversation-scoped: its name starts with `agencyOperatorSessionPrefix()` (`agency-operator-`) and there is no derivable `projectId` to compare against. So the refusal rule is **prefix-based**: refuse any resolved name that starts with that prefix, and say so in the returned error. Do not invent a runtime endpoint that reports "the current session" — nothing in this repo has one.

### 2c. Abort + wipe, and where the client comes from

`delete(id)` is the stop: it aborts the run and wipes the session, the same call `wipeMrSessions` (`relay/dispatch.ts:536`) and the guardian pruner (`delete` calls in `src/cli/guardian-daily.ts`) already use. `RuntimeApi` exposes no `stop`; do not add a stop route the relay does not have.

The client cannot come from `ToolContext`: that seam carries GitLab only (`src/tools/types.ts`, `src/tools/core/acl.ts`), and threading it in would import `@flue/runtime` into the operator's context. Build it in the adapter from env:

- Export a small factory from `src/runtime/session-control.ts` (new, Flue-free, no `@flue` import). It wraps `RuntimeClient.fromEnv`, the only construction path in the repo (`relay/server.ts:363`, `src/cli/guardian-daily.ts:100`, `operator-start.ts`, `steward-daily.ts`), and returns a narrow client the body consumes:
  ```ts
  export type SessionControlClient = {
    list(): Promise<Array<{ id: string; name?: string; status: string }>>;
    delete(id: string): Promise<void>;
  };
  ```
- The factory returns `null` when the runtime env is absent (`fromEnv` throws). The body then returns `{ stopped: false, error: "runtime client not configured" }` instead of throwing — the same shape as the adapter path when the token is missing.
- The body takes the client as an injectable parameter so tests never touch the network. Keep it a narrow injected interface; never import the concrete `RuntimeClient` into `src/tools/core/`.
- `@slopkit/runtime-client` is a normal runtime dependency (it is installed today), so `layers/operator-kit` needs no new `materializeGenerator` link for it. That layer currently links only `node_modules/pg`; verify the adapter actually resolves the package in a live session and note the result, rather than assuming it.

**Runtime env the session may not carry.** `RuntimeClient.fromEnv` reads a runtime URL and token that `operatorCreateEnv` does not forward, so on a Rig-created operator session the factory may legitimately return `null` and `session_stop` becomes a no-op with a clear error. Do not widen `operatorCreateEnv` speculatively: the stop tool has no automated verifier this round, and a half-configured client that "stops nothing quickly" is worse than an honest error. This is the named unknown for the human in the MR note. If they want stop usable in a live session, that is a one-line env addition plus a note — ask; do not guess.

### 2d. Output and behavior

- Success: `{ stopped: true, name: "agency-<project>-<iid>-<role>" }` (the SPEC's wording).
- Never write a `status::` label on another MR: the tool's authority is the token, not a state-machine edge. Say so in both the adapter description and the body's doc comment.
- No re-dispatch. Retry is the normal label-driven dispatch (the relay recreates on the next event) or a fresh prompt from the operator. Put this in the description so the model does not try to "restart" inline.

## 3. ACL and layer wiring

Order matters: the adapter-set guard test (`src/tools/opencode/adapters.test.ts`) compares adapter files and `layers/operator-kit` `tools` keys against the operator row, so all three edits land together or CI fails.

- `src/tools/types.ts` — add the **type only**: `| "session.stop"` to `ToolName`. `ToolContext` is unchanged.
  - Note: `ALLOWED` is keyed by `KitRole`, not by the ACL constants in `relay/dispatch.ts`, so it does not gate dispatch labels. Do not assume a relation back to `ALL_ALLOWED`; if you want the note that the original epic plan suggested, put it wherever the reference actually is.
- `src/tools/acl.ts` — add `"session.stop"` to `ALLOWED.operator` only. The steward keeps `session.transcripts` and does **not** get stop; no other role gets either.
- `src/tools/acl.test.ts` — replace the two assertions that `session.stop` is absent ("keeps session.stop (M4) … out") with the positive exact-set expectation, and keep a negative that a non-operator role (e.g. `reviewer`) lacks it.
- `src/tools/opencode/session-stop.ts` (new) — adapter, modeled on `src/tools/opencode/session-transcripts.ts`. Key `"session-stop"`. Imports via the bare `@slopkit/agency/...` specifier (the `!42` rewrite contract); create a separate `src/runtime/` module for the factory instead of importing `relay/server.ts`, which would drag the whole relay into the operator's import graph.
- `layers/operator-kit/default.nix` — one `tools."session-stop"` entry, plus one `files.".opencode/kit/runtime/session-control.ts"` mirror entry. Add the transitive-import `files` entries the mirror needs (for example `src/tools/core/session-stop.ts`); `flake-checks` loads every adapter, so a missing file fails there rather than in a live session.

## Files (starting points)

- New: `src/tools/core/session-stop.ts`, `src/tools/core/session-stop.test.ts`, `src/tools/opencode/session-stop.ts`, `src/runtime/session-control.ts` (+ test).
- Changed: `src/tools/types.ts`, `src/tools/acl.ts`, `src/tools/acl.test.ts`, `layers/operator-kit/default.nix`, and the `!42` adapter guard test if it pins the old set.
- Do **not** touch: `src/tools/create-tools.ts`, `src/agents/shared.ts`, `relay/**`, `layers/agency/**`, `src/dispatch/**`, the eight Flue roles' wrappers.

## Acceptance

- [ ] `session_stop` stops a named session and returns `{ stopped: true, name }`.
- [ ] `session_stop` resolves `(projectId, mrIid, role)` to the same name the relay dispatches, via `agencySessionName` (asserted against the helper, including the `mrIid <= 0` push form).
- [ ] `session_stop` refuses every name under `agencyOperatorSessionPrefix()` and stops nothing.
- [ ] Zero matches and multiple matches return the documented errors and delete nothing.
- [ ] `session_stop` never calls `applyStatusChange` and never re-dispatches (asserted: no `mr.*`/`create` call on the client).
- [ ] A missing runtime client returns `{ stopped: false, error: "runtime client not configured" }` rather than throwing.
- [ ] `toolsAllowedForRole("operator")` contains `session.stop`; the exact-set assertion for `reviewer` (and the steward) does not.
- [ ] The adapter set, the layer `tools` keys, and the ACL row are equal (the `!42` guard test passes).
- [ ] `session.transcripts` for the operator is confirmed per §1 and needs no new code.
- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.

## Verify

- Unit: target resolution (bare name, triple, push form), prefix disambiguation, zero/many matches, self-refusal, the no-client path, and the no-status/no-redispatch assertions. ACL table and adapter/layer equality.
- Manual (human, optional): stop a real session and watch the next label event recreate it. There is no automated stop verifier this round — say so rather than implying it passed.

## Risks

- **`!42` is not merged.** Then the core seam and the adapter directory do not exist. Re-read the checkout; if the seam is missing, say so in the MR note and stop rather than inventing a parallel path.
- **Layer placement.** The operator never composes `layers/agency`; declarations there never reach the session. `operator-kit` is the placement.
- **Flue leak.** Importing the runtime client from `relay/server.ts` would drag the relay into the operator's context. Keep the factory in `src/runtime/`.
- **Name drift.** Resolution must go through `agencySessionName`/`agencySessionPrefix`. A hand-built string stops the wrong session or none, silently.
- **The runtime env gap** in §2c: stop may be honest-but-unusable in a live Rig session until someone decides to forward the runtime URL/token. It must be a named unknown in the MR note, not a silent widening.
