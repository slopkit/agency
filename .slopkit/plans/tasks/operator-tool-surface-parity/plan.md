---
title: Give the operator the full session-control tool surface (transcripts + stop adapters)
status: "status::draft"
kind: task
parent: operator-session-control
spec: operator-agent
source_mr_iid: 40
split_from_mr_iid: 40
mr_iid: 55
---
Parent epic: `operator-session-control` (MR !40). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M4 (source MR !36).

**Outcome:** the operator can read any agent's Flue transcripts and stop a session, through the same adapter path as its other tools. `session_stop` aborts the run by deleting the session, refuses the operator's own session, and never re-dispatches.

**Blocked by:** task `operator-tools-shared-core` (same epic, `operator-role`). That task moves the tool bodies into the Flue-free `src/tools/core/`, adds `src/tools/step.ts` and the `src/tools/opencode/` adapters, and is where the layer `tools.<name>.source` wiring and the no-Flue guard test come from. This task builds on it; do not start before it merges.

## What already exists (re-verified against this branch, 2026-10-14)

The `operator-tools-shared-core` seam is **merged**: `src/tools/core/`, `src/tools/opencode/`,
`src/tools/step.ts`, and `src/tools/context.ts` all exist. The block in the header is satisfied, so
this task is unblocked. Verified facts the Developer should not re-derive:

- `src/tools/acl.ts` already puts `session.transcripts` in `ALLOWED.operator` (landed with `!43`).
  Only `session.stop` is missing. `ToolName` in `src/tools/types.ts` likewise lacks only
  `"session.stop"`.
- `src/tools/core/session-transcripts.ts` (`sessionTranscripts(ctx, data)`) and the adapter
  `src/tools/opencode/session-transcripts.ts` exist. The adapter is declared on `layers/operator-kit`
  under `tools."session-transcripts"`, and its transitive imports are mirrored as
  `files.".opencode/kit/tools/core/session-transcripts.ts"` and friends. The transcripts ACL item is
  therefore already delivered; §1 is a re-check, not new code.
- **The adapter contract** (`src/tools/opencode/shared.ts`, `rewrite.test.ts`): adapters import the
  bodies through the **bare** specifier `@slopkit/agency/<path>.ts`, keep the `.ts` extension, and
  import `shared.ts` the same way. `layers/operator-kit`'s `rewriteTool` swaps the literal prefix
  `"@slopkit/agency/` → `"../kit/` at install time. So an adapter's imports are rewritten to
  `../kit/...`, which resolves under `$HOME/.opencode/kit/` only if the layer mirrors each target as a
  `files.".opencode/kit/<path>.ts"` entry. The repo source keeps the bare form for `tsc` via
  `package.json` `exports`.
- `src/tools/no-flue.test.ts` walks each adapter's **relative** import graph and fails if any reached
  file imports `@flue/runtime` or is `src/agents/shared.ts`. It does not scan `src/runtime/`, so the
  new factory is covered only through the adapter that imports it — keep it Flue-free.
- The operator never composes `layers/agency` and there is no `src/agents/operator.ts`. Its tools
  reach it only through `layers/operator-kit` `tools.<name>.source` adapters plus the
  `files.".opencode/kit/..."` mirror entries for their transitive imports.
- `relay/dispatch.ts` declares the structural `RuntimeApi` (`getByName`, `list`, `create`, `prompt`,
  `delete`, `trigger`) and already imports `agencyOperatorSessionName`/`agencySessionName`/
  `agencySessionPrefix` from `src/runtime/session.ts`. `relay/server.ts`'s `resolveClient` wraps
  `RuntimeClient.fromEnv(env)` and returns `null` on throw — but `resolveClient` is **not exported**
  today, which is why the factory in §2c must be its own module (importing `relay/server.ts` would
  drag the relay into the operator's import graph).
- `RuntimeClient.fromEnv` is the only construction path in the repo (`relay/server.ts:363`,
  `src/cli/operator-start.ts:115`, `src/cli/guardian-daily.ts:100`, `src/cli/steward-daily.ts:104`).
  It reads `RIG_RUNTIME_URL` / `RIG_RUNTIME_TOKEN` (see `relay/README.md`), and throws when they are
  absent — the basis for the §2c "not configured" path.

## 1. `session_transcripts` for the operator — confirm, do not rebuild

If `!42` merged as planned, `src/tools/opencode/session-transcripts.ts` exists and the ACL row already allows it. Pass criteria:

- `src/tools/acl.test.ts` asserts `session.transcripts` in `toolsAllowedForRole("operator")` (the exact-set assertion already covers this; keep it green).
- `src/tools/opencode/adapters.test.ts` (the set-equality guard) passes with the transcripts adapter present.
- The single DSN chain (`STEWARD_FLUE_DATABASE_URL || FLUE_DATABASE_URL || DATABASE_URL`) and the bounded window (`sinceDays` 1–30, `maxSessions` 1–100) are unchanged. Do **not** add a per-role DSN path or a second variant.
- `FLUE_DATABASE_URL` reaches the operator session only through `operatorCreateEnv` (M2/M1, `src/runtime/operator-env.ts`). No layer change here, and in particular do not add `FLUE_DATABASE_URL` to `layers/operator-kit` — `flake.nix` asserts the operator-kit secretspec has no `FLUE_DATABASE_URL` (the operator composes no flue layer).

If any of those is false on the checkout you get, write the missing piece in this task rather than opening a new one. On this branch they all hold: the exact-set assertion in `src/tools/acl.test.ts` (`"is exactly the M1 list …"`) already names `session.transcripts`, the `adapters.test.ts` coverage test passes with the transcripts adapter present, and the DSN chain and clamps in `src/tools/core/session-transcripts.ts` are the ones above.

## 2. `session_stop` — the one new tool

The body is plain TypeScript with **no** `@flue/runtime` import; the Flue-free rules and the `StepRunner` seam are `!42`'s. There is no steward or MR-role wrapper for this tool: it is operator-only, so it needs the core function, the adapter, the layer entries, and the ACL row — nothing in `src/tools/create-tools.ts`.

### 2a. Target resolution, reuse the name helpers

`src/runtime/session.ts` is already mirrored into the session kit (`files.".opencode/kit/runtime/session.ts"`), so the adapter's import chain stays Flue-free. Resolve by `list()` and exact name — do not hand-build a name string: the prefix helper has a `push-` branch that a naive `` `agency-${projectId}-${mrIid}-${role}` `` would miss.

- `sessionName: string` — exact match.
- `projectId`, `mrIid`, `role` — build with `agencySessionName(projectId, mrIid, role)`.

Resolution is one `list()` snapshot. Match first on exact `name`, else on
`agencySessionPrefix(projectId, mrIid)` + the `role` suffix. Because the prefix form already
includes the `push-` branch for `mrIid <= 0`, the triple resolves to the same string the relay
dispatches for both a normal MR and a direct push — do not hand-build either string.

Ambiguity outcome (asserted in tests below):

- zero matches → `{ stopped: false, error: "no session <name>" }`;
- more than one match → `{ stopped: false, error: "multiple sessions ...", candidates: [names] }` and stop nothing;
- exactly one → stop it. Because the resolution is exact-name plus `agencySessionPrefix` matching, one match means one `list()` snapshot; there is no by-id race to reconcile. If you end up needing `getByName`, say so in the MR note instead of silently widening the interface.

### 2b. Self-refusal

Two rules, and the prefix rule is the one that covers the operator's own session:

- **Prefix.** Refuse any resolved name that starts with
  `agencyOperatorSessionPrefix()` (`agency-operator-`), and say so in the
  returned error. The operator is conversation-scoped, and every operator
  session — the caller's own and any peer's — carries that prefix.
- **Owner name.** Also refuse the resolved name when it equals
  `KIT_SESSION_NAME`, the session-identity contract `main` established for the
  subscription tools (`operatorCreateEnv`'s `ownerSession` fills it, and both
  entry points now supply the name they created the session with). This makes
  "this session" identifiable without inventing a runtime endpoint.

Do not read `RIG_SESSION_NAME`: `slopkit/rig` sets it only in the interactive
attach shell (`runtime-rs/crates/rig-runtime/src/ws.rs`, `shell_loop`), not in
the ACP work service where the operator's tools run, so it is empty in a live
session and the check would be inert. The regression test must call
`sessionStop` **without** an `env` argument so the default path is exercised;
injecting `env` by hand hides exactly this failure.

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
- The body takes the client as an injectable parameter so tests never touch the network. Keep it a narrow injected interface; never import the concrete `RuntimeClient` into `src/tools/core/`. Mirror the `session-transcripts` split: the body takes `(ctx: ToolContext, data, client)` and calls `assertAllowed(ctx, "session.stop")` first (the ACL check lives **with the body**, per `src/tools/core/acl.ts`), then the client.

**`@slopkit/runtime-client` must be *linked*, not just installed.** The factory's import reaches
`@slopkit/runtime-client`, which is a production dependency, so it is already inside the
`agencyTools` derivation (`$out/lib/node_modules/@slopkit/runtime-client`) — but
`layers/operator-kit`'s `materializeGenerator` today links **only** `node_modules/pg`
(`links."node_modules/pg" = "${agencyTools}/lib/node_modules/pg";`). Node resolution from
`.opencode/tools/session-stop.ts` walks up to `$HOME/node_modules`, where only `pg` is present, so
the package would not resolve in a live session. Add:

```nix
links."node_modules/@slopkit/runtime-client" =
  "${agencyTools}/lib/node_modules/@slopkit/runtime-client";
```

One link suffices: `@slopkit/runtime-client@0.4.2` declares **no** dependencies
(`package-lock.json` entry has only `engines`), so there is no subtree to link — the earlier "no new
link needed" reading was wrong. Link it at `$HOME/node_modules/...` (not
`.opencode/node_modules/...`) for the same reason `pg` is: the opencode layer `initCapture`s
`.opencode/node_modules` wholesale and would replace anything there.

**Forward the runtime env so stop works in the session (human decision, 2026-10-14).** The human
confirmed stop must work on a live operator session, so this task also forwards the runtime
credentials through `operatorCreateEnv`. `RuntimeClient.fromEnv` reads exactly
`RIG_RUNTIME_URL` and `RIG_RUNTIME_TOKEN` and throws when either is empty (verified against
`@slopkit/runtime-client@0.4.2`'s compiled `fromEnv`). `operatorCreateEnv` forwards neither today,
so the factory would return `null` on every Rig-created operator session.

- `src/runtime/operator-env.ts` — in `operatorCreateEnv`, forward both when present, in the same
  trim-and-omit blanks style as the existing fields:
  ```ts
  const runtimeUrl = (env.RIG_RUNTIME_URL || "").trim();
  if (runtimeUrl) out.RIG_RUNTIME_URL = runtimeUrl;
  const runtimeToken = (env.RIG_RUNTIME_TOKEN || "").trim();
  if (runtimeToken) out.RIG_RUNTIME_TOKEN = runtimeToken;
  ```
  Callers already pass their own env: the relay (`relay/dispatch.ts:441`, which holds both from
  `deploy.nix` secrets) and the CLI (`src/cli/operator-start.ts:122`). No caller changes.
- `src/runtime/operator-env.test.ts` — extend: both vars forwarded when present; either omitted (not
  blank-forwarded) when absent; the `RIG_RUNTIME_*` pair alone still returns an object (it must not
  be swallowed by the "nothing available → undefined" guard, which keys off `Object.keys(out)`).
  Because `fromEnv` throws without both, forwarding them together is the honest unit: do not forward
  a URL without a token.
- **Blast radius, state it in the MR note.** `RIG_RUNTIME_TOKEN` is the relay's bearer token for the
  whole Rig supervisor API, so the operator session gains full supervisor authority (list/create/
  prompt/delete any session). That is the surface `session_stop` needs and the operator's authority
  is explicitly "the token, not a state-machine edge" (SPEC), so this is intended — but it is a real
  widening, not a small one. A scoped/limited runtime token would be the tighter design; it is out of
  scope here unless the human asks. Alternatively the operator could point at the **in-cluster**
  service URL via a distinct variable, but `fromEnv` reads the two names above only, so no new knob.

The factory still returns `null` (and the body returns `runtime client not configured`) when the env
is genuinely absent — e.g. a hand-started session or a caller that passes no runtime env. That path
stays as the defensive fallback; it is no longer the *expected* outcome for a Rig-created session.

### 2d. Output and behavior

- Success: `{ stopped: true, name: "agency-<project>-<iid>-<role>" }` (the SPEC's wording).
- Never write a `status::` label on another MR: the tool's authority is the token, not a state-machine edge. Say so in both the adapter description and the body's doc comment.
- No re-dispatch. Retry is the normal label-driven dispatch (the relay recreates on the next event) or a fresh prompt from the operator. Put this in the description so the model does not try to "restart" inline.

## 3. ACL and layer wiring

Order matters: the adapter-set guard test (`src/tools/opencode/adapters.test.ts`) compares adapter files and `layers/operator-kit` `tools` keys against the operator row, so all three edits land together or CI fails.

- `src/tools/types.ts` — add the **type only**: `| "session.stop"` to `ToolName`. `ToolContext` is unchanged.
  - Note: `ALLOWED` is keyed by `KitRole`, not by the ACL constants in `relay/dispatch.ts`, so it does not gate dispatch labels. Do not assume a relation back to `ALL_ALLOWED`; if you want the note that the original epic plan suggested, put it wherever the reference actually is.
- `src/tools/acl.ts` — add `"session.stop"` to `ALLOWED.operator` only. The steward keeps `session.transcripts` and does **not** get stop; no other role gets either.
- `src/tools/acl.test.ts` — two edits, both in `describe("operator acl")`:
  - the exact-set assertion (`"is exactly the M1 list — nothing early, nothing missing"`) gains
    `"session.stop"`;
  - the test `"keeps session.stop (M4) and session.subscribe (M3) out"` currently asserts
    `session.stop` is absent — replace that half with a positive expectation and keep the
    `session.subscribe` half. Add a negative that a non-operator role lacks stop (e.g. `steward`, in
    `describe("steward acl")`, which already tests the read side; `reviewer` is equally fine).
- `src/tools/opencode/adapters.test.ts` — the test `"never declare session.stop (M4) or
  session.subscribe (M3)"` asserts `"session-stop.ts"` is absent. Delete the `session-stop.ts` line
  (keep the `session-subscribe.ts` line; M3 is still out). The coverage test
  (`"cover exactly the operator ACL row"`) then passes only once the adapter, the ACL row, and the
  layer key all agree — which is the drift guard, so land all three edits together.
- `src/tools/opencode/session-stop.ts` (new) — adapter, modeled on `src/tools/opencode/session-transcripts.ts`. Key `"session-stop"`. Imports via the bare `@slopkit/agency/...` specifier (the `!42` rewrite contract); create a separate `src/runtime/` module for the factory instead of importing `relay/server.ts`, which would drag the whole relay into the operator's import graph.
  - Adapter imports (all bare, all need a mirror entry): `@slopkit/agency/tools/core/session-stop.ts`, `@slopkit/agency/runtime/session-control.ts`, and `@slopkit/agency/tools/opencode/shared.ts` (already mirrored). `shared.ts`'s `operatorContext()` supplies the `ctx` the body's `assertAllowed` needs.
  - `src/runtime/session-control.ts` imports `./session.ts` **relatively** (`agencySessionName`/`agencySessionPrefix`/`agencyOperatorSessionPrefix`), not through the bare agency specifier: both files are mirrored side by side under `.opencode/kit/runtime/`, so the relative form needs no rewrite. `src/runtime/session.ts` is already mirrored (`files.".opencode/kit/runtime/session.ts"`). Do **not** import the session helpers from `relay/dispatch.ts` — that re-exports them but drags the relay in.
- `layers/operator-kit/default.nix` — one `tools."session-stop"` entry (`source = rewriteTool ../../src/tools/opencode/session-stop.ts;`), plus `files` mirror entries for every new file in the adapter's transitive graph:
  - `files.".opencode/kit/tools/core/session-stop.ts".source = ../../src/tools/core/session-stop.ts;`
  - `files.".opencode/kit/runtime/session-control.ts".source = ../../src/runtime/session-control.ts;`
  - (the `runtime/session.ts`, `tools/opencode/shared.ts`, `tools/types.ts`, and `tools/core/acl.ts` mirrors already exist)
  - plus the `links."node_modules/@slopkit/runtime-client"` entry from §2c.
  - `flake-checks` loads every adapter, so a missing `files` entry fails there rather than in a live session; `rewrite.test.ts` fails in unit CI if a bare specifier lacks the `.ts` extension.

## Files (starting points)

- New: `src/tools/core/session-stop.ts`, `src/tools/core/session-stop.test.ts`, `src/tools/opencode/session-stop.ts`, `src/runtime/session-control.ts` (+ test).
- Changed: `src/tools/types.ts`, `src/tools/acl.ts`, `src/tools/acl.test.ts`, `src/tools/opencode/adapters.test.ts`, `src/runtime/operator-env.ts` (+ `operator-env.test.ts`), `layers/operator-kit/default.nix` (one `tools` key, two `files` mirrors, one `links` entry).
- Do **not** touch: `src/tools/create-tools.ts`, `src/agents/shared.ts`, `relay/**`, `layers/agency/**`, `src/dispatch/**`, the eight Flue roles' wrappers.

## Acceptance

- [ ] `session_stop` stops a named session and returns `{ stopped: true, name }`.
- [ ] `session_stop` resolves `(projectId, mrIid, role)` to the same name the relay dispatches, via `agencySessionName` (asserted against the helper, including the `mrIid <= 0` push form).
- [ ] `session_stop` refuses every name under `agencyOperatorSessionPrefix()` and stops nothing.
- [ ] Zero matches and multiple matches return the documented errors and delete nothing.
- [ ] `session_stop` never calls `applyStatusChange` and never re-dispatches (asserted: no `mr.*`/`create` call on the client).
- [ ] A missing runtime client returns `{ stopped: false, error: "runtime client not configured" }` rather than throwing (defensive path, not the live-session outcome).
- [ ] `operatorCreateEnv` forwards `RIG_RUNTIME_URL` and `RIG_RUNTIME_TOKEN` when present (both or neither), so `RuntimeClient.fromEnv` succeeds in a Rig-created operator session; `operator-env.test.ts` covers present/absent.
- [ ] `session.stop` is in `toolsAllowedForRole("operator")`; the steward's exact set does not contain it.
- [ ] The adapter set, the layer `tools` keys, and the ACL row are equal (the `adapters.test.ts` coverage test passes, with the `session-stop.ts` negative flipped).
- [ ] `layers/operator-kit` mirrors every new file the adapter's graph reaches and links `@slopkit/runtime-client` at `$HOME/node_modules` (§2c); a live session can `import` the package (note the result — do not assume).
- [ ] `session.transcripts` for the operator is confirmed per §1 and needs no new code.
- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.

## Verify

- Unit: target resolution (bare name, triple, push form), prefix disambiguation, zero/many matches, self-refusal, the no-client path, and the no-status/no-redispatch assertions. ACL table and adapter/layer equality. `operatorCreateEnv` forwards the runtime env pair.
- Manual (human, optional): stop a real session from a live operator conversation and watch the next label event recreate it. The env is now forwarded, so the live stop is expected to work — but there is still no automated end-to-end verifier this round, so report the manual result as a human check, not a CI pass.

## Risks

- **The seam moves under you.** `operator-tools-shared-core` is merged on this branch (verified above), so the block is cleared. If a later checkout contradicts that (no `src/tools/core/`, no `src/tools/opencode/`), say so in the MR note and stop rather than inventing a parallel path.
- **Layer placement.** The operator never composes `layers/agency`; declarations there never reach the session. `operator-kit` is the placement.
- **Flue leak.** Importing the runtime client from `relay/server.ts` would drag the relay into the operator's context. Keep the factory in `src/runtime/`.
- **Module not linked.** The factory's `@slopkit/runtime-client` import resolves only if the layer links it into `$HOME/node_modules` (§2c). Installed in the derivation is not the same as linked into the session; a missing `links` entry fails at session load, not in unit tests.
- **Import-form trap.** The layer rewrites only the bare `"@slopkit/agency/` prefix. An adapter that reaches a body via a relative path (or a helper import added to `shared.ts` without a mirror) resolves in `tsc` but not in the installed session. Keep adapter imports bare + `.ts`, keep intrakit imports relative, and add the mirror for every new target.
- **Name drift.** Resolution must go through `agencySessionName`/`agencySessionPrefix`. A hand-built string stops the wrong session or none, silently.
- **Runtime authority widening.** Forwarding `RIG_RUNTIME_TOKEN` gives the operator session the relay's full supervisor authority (any session, not just stop). Intended per the SPEC ("authority is the token, not a state-machine edge") and required for live stop, but name it in the MR note; a scoped token is the tighter follow-up, out of scope here.
- **Env consistency.** `fromEnv` needs both vars; forwarding one without the other still throws and the factory returns `null`. Forward them as a pair and assert that in `operator-env.test.ts`.
- **The runtime env gap** is now **closed by decision** (2026-10-14): `operatorCreateEnv` forwards `RIG_RUNTIME_URL`/`RIG_RUNTIME_TOKEN`, so a Rig-created session's factory returns a real client. The "not configured" path remains only for sessions started without that env.
