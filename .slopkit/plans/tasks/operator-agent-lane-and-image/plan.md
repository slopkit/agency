---
title: Operator agency lane, layer compose, and published image
status: "status::draft"
kind: task
parent: operator-role
spec: operator-agent
source_mr_iid: 38
split_from_mr_iid: 38
---
Parent epic: `operator-role` (MR !38). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M1 (source MR !36).

**Human decision (2026-10-12, MR note):** Flue must not run in the operator session. OpenCode is
the session runtime, not a tool the operator drives. This overturns the epic plan's "Flue stays the
agent module" note on !38 and the SPEC's M1 wording; the epic/SPEC must be corrected in the same
pass, not just this task.

**Outcome:** `agents/agency-operator/` composes `opencode` so the session runs OpenCode's ACP as its
work service, with no `flue-agent-server` process; the root flake exposes the operator package/check
with no special-casing; `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest`.

**Files:** `agents/agency-operator/flake.nix` (new), `agents/agency-operator/default.nix` (new),
`flake.nix` (root). `agents/role-outputs.nix` and `scripts/ci-publish-agents.sh` need no change.

## 1. What the runtime actually does with two services (verified, not guessed)

Traced in the pinned `slopkit/rig` (`modules/agent/lib.nix`, `materialize.nix`,
`runtime-rs/…/session_services.rs`, `harness_runner.rs`):

- `collectServices` keeps exactly one work service: `lastWork` = the last service with `work` in
  resolved compose order, and it sets `work = null` on all others. `resolveCompose` emits
  dependencies before the layer that declares them, and the module system concatenates the two
  `agent.compose` lists, so the operator's effective order ends `… flue … agency … opencode devenv
  gitlab`. **OpenCode is last, so OpenCode's ACP block already wins and `services.flue.work` is
  stripped — with no override needed.** My first draft had this backwards; the human's note settles
  it in the direction the runtime picks by default.
- `harness.json` `{ mode = "service" }` is written by `materialize.nix` whenever *any* composed
  service has `work`. It is not Flue-specific. An OpenCode-only session needs no Flue harness.
- `harness_runner` then reads `services.json`, finds the ACP work service, `connect_acp_work`s to
  it, and posts the prompt there. The ACP client is registered only for the work service.
- Stripping `work` does **not** stop a service. `services.flue` still runs as a sidecar with the
  flue layer's `ready` probe, and `start_session_services` rolls back **every** service (including
  OpenCode) if any one fails its ready probe or exits. So leaving `services.flue` in place is both a
  pointless Flue process and a startup failure mode for the whole session.

## 2. The blocker: `agency` forces `flue`, and compose cannot drop a service

`role.nix` composes `unslop` + `agency`. The `agency` layer (`layers/agency/default.nix`) declares
`compose = [ layers.flue layers.git ]`, injects `services.flue.env.FLUE_DB_MODULE`, and installs
`@slopkit/agency` with `--omit=peer`, so `@flue/cli`, `@flue/runtime`, `@flue/postgres` and `nodejs`
resolve from `/lib/node_modules`, supplied **only** by the `flue` layer. Every `@slopkit/agency`
tool and agent imports `@flue/runtime` (`defineTool`, `useSkill`).

There is no supported way to compose a layer for its packages but drop its `services` block:
`mergeService` overrides fields, and a service whose `command` resolves to null throws. So "Flue
does not run" and "the shared `agency` layer loads" pull against each other. Two ways out:

- **A. OpenCode-native operator tools (no Flue at all).** Give the operator its own lane module
  that does not compose `flue` and does not depend on `@slopkit/agency`'s Flue tools. Tools become
  OpenCode tools (`agent.tools` → generated `opencode.json`), and any repo access the operator needs
  is a plain Node/glab script, not `defineTool`. This is the only reading that truly means "no Flue
  here," and it moves the operator's tool surface out of `src/tools/` — a real change to the epic's
  lane B and the SPEC, not a Nix tweak.
- **B. Keep `flue` composed for its packages, accept that it declares a service.** Not acceptable
  as-is: the flue service still starts and still risks the rollback in §1. Suppressing it cleanly
  needs a rig-side affordance (compose a layer's packages without its services, or
  `services.<name>.enable = false`), which does not exist today. Asking rig for it is the honest
  path if A is too large for this milestone.

The repo's own preference is to import kit layers from `slopkit/rig` rather than vendor them, so a
local "flue packages minus its service" module is not the answer — that would copy rig internals.

**This is the one open decision.** Everything else in the task is independent of it.

## 3. Lane files (independent of the §2 decision)

- `agents/agency-operator/flake.nix` (new) — copy `agents/agency-developer/flake.nix`: inputs
  `nixpkgs`, `kit`; `role = "operator"`; one-line `description`; `extraLayerModules` with
  `inherit (kit.layers) opencode;` (`gitlab`, `devenv` as the other roles do). `role-outputs.nix`
  merges `extraLayerModules` over its base map, so no edit there.
- `agents/agency-operator/default.nix` (new) — **do not** use the shared `role.nix` unchanged if §2
  chooses A, because `role.nix` composes `agency` (hence `flue`). A's module composes
  `opencode` + `devenv` + `gitlab` + `unslop` and sets `agent.name = "agency-operator"` itself.
  If the decision is B-plus-a-rig-ask, keep `role.nix` and drop nothing, awaiting the rig change.
- Keep the directory name `agency-operator`; the workspace catalog and `rig publish` key on the
  agent card name. No `src/agent/opencode.ts`.
- No `services.flue.work` override, and no `agent.services.flue` at all under A.

## 4. Root flake wiring

- `flake.nix` — add `operator = "Agency operator: chat-driven multi-repo orchestrator.";` to `roles`.
  That alone yields `packages.agents-agency-operator{,-root}`, the `catalogAgents` entry, and the
  published image.
- Adding `opencode` to the root `layerModules` map is optional. The operator image gets the layer
  from its own `extraLayerModules`; the root map only buys a `layers-opencode-root` package and a
  `rig.layers` catalog entry.
- New check `agency-operator-opencode`: `opencode`, `devenv`, `gitlab` in `operator/compose.json`;
  `opencode` absent from `developer/compose.json`; `services.flue` **absent** from
  `operator/services.json` (this is the assertion that pins the human's decision); and
  `services.opencode` present with `work.kind == "acp"`. Under decision B the last two assertions
  invert, and the check's comment must say the rig affordance is still pending.

## 5. Acceptance

- [ ] `nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-operator-opencode'` passes.
- [ ] `nix build --no-link --print-out-paths '.#packages.x86_64-linux.agents-agency-operator'` and
      `…-root` both evaluate.
- [ ] Operator `compose.json` has `opencode`, `devenv`, `gitlab`; developer does not gain `opencode`.
- [ ] Operator `services.json` has no `services.flue`, and `services.opencode` is the work service.
- [ ] A session started from the image runs OpenCode's ACP and answers a prompt (needs the §2
      decision plus lane B's `src/agents/operator.ts` / OpenCode tool surface).
- [ ] `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest`, no
      `scripts/ci-publish-agents.sh` edit.

## Notes on files the scaffolder listed

- `agents/avatars.nix` — optional here. `role.nix` reads `avatars.${role} or ""`, so a missing
  entry gives an empty avatar, not a failure. If §2 chooses A and this task stops using `role.nix`,
  the avatar line and the `agent.name`/description move into the operator module.
- `agents/role-outputs.nix` — no change unless A drops `role.nix` and needs a different outputs
  shape; prefer keeping `role-outputs.nix` and only replacing the module it imports.
- `agents/avatars.nix` / `flake.nix` root input — no new `kit` input needed; `opencode` is already
  in `kit.layers`.

## Sequencing note

The image only runs correctly once the operator's runtime surface exists (`src/agents/operator.ts`
under B, or the OpenCode tool config under A). Land this task and the TS lane on the same branch, or
land the TS lane first. Do not publish-and-run this alone.
