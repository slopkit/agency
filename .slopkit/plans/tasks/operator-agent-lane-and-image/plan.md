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

**Human decision (2026-10-12, MR notes):** OpenCode is the work layer. No Flue in the operator
session at all. This is not "OpenCode beside Flue"; the operator composes no `flue` layer, runs no
`flue-agent-server`, and uses no `@slopkit/agency` Flue tools. It overturns the epic plan's "Flue
stays the agent module" note and the SPEC's M1 wording, so both need the same correction.

**Outcome:** `agents/agency-operator/` runs OpenCode's ACP as its only work service, with no Flue
process, no `FLUE_AGENT_MODULE`, and no `@flue/*`; the root flake exposes the operator
package/check with no special-casing; `publish-agents` publishes
`repo.slopkit.dev/agency-operator:latest`.

**Files:** `layers/operator-kit/default.nix` (new, see §2), `agents/agency-operator/flake.nix`
(new), `agents/agency-operator/default.nix` (new), `flake.nix` (root).
`agents/role-outputs.nix` and `scripts/ci-publish-agents.sh` need no change.

## 1. What the runtime does (verified in the pinned rig)

Traced in `slopkit/rig` (`modules/agent/lib.nix`, `materialize.nix`,
`runtime-rs/…/session_services.rs`, `harness_runner.rs`):

- `collectServices` keeps the last service with `work` in resolved compose order and nulls `work` on
  the rest. With only `opencode` composed, its ACP block is the work service.
- `harness.json` `{ mode = "service" }` is written whenever any service has `work`. Not Flue-specific.
- `harness_runner` finds the ACP work service, connects, and posts the prompt. No Flue needed.
- `layers/opencode` generates `opencode.json` with `model` + `provider` from the composed `models`,
  `tools` from `agent.tools` (empty is allowed), and `skills = ["~/skills"]`. `services.opencode`
  runs `bash ./harness/opencode/acp.sh` → `opencode acp`. `pkgs.opencode` is on PATH.

So composing `opencode` alone is a complete session runtime. The work is removing Flue's hooks into
the lane, not wiring OpenCode.

## 2. Why the lane cannot reuse `role.nix` or `layers/agency`

- `role.nix` composes `unslop` + `agency` and sets `services.flue.env.FLUE_AGENT_MODULE`.
- `layers/agency` declares `compose = [ layers.flue layers.git ]`, injects
  `services.flue.env.FLUE_DB_MODULE`, and installs `@slopkit/agency` with `--omit=peer`. That npm
  package's tools all `import { defineTool } from "@flue/runtime"`, and `@flue/*` plus `nodejs` come
  from the `flue` layer's `/lib/node_modules`. There is also no way to compose a layer for its
  packages without its `services`: `mergeService` overrides fields, and a null-command service
  throws.

So the operator gets its own toolkit layer instead of `layers/agency`. Do not edit `layers/agency`;
the eight existing roles must keep Flue. New `layers/operator-kit/default.nix`, an `agency` layer
with the Flue parts removed:

- `compose = [ layers.git ];` (git only; no `flue`).
- Drop `services.flue.env.FLUE_DB_MODULE`, the `@slopkit/agency` npm package, `agencyNpm`, and the
  Flue secrets `FLUE_DATABASE_URL` / `FLUE_MODEL`.
- Keep the secrets the operator still needs: `GITLAB_TOKEN`, `GITLAB_WEBHOOK_TOKEN`,
  `GITLAB_HOST` (default `gitlab.techtailors.net`), `KIT_MEMORY_GROUP` (default `slopkit`),
  `DEEPSEEK_API_KEY`, optional `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`.
- Keep `models.default = "deepseek/deepseek-chat"` and the DeepSeek provider, so OpenCode's generated
  `opencode.json` carries the model and provider.
- Keep the sandbox network allow list (GitLab host + DeepSeek + OpenAI/Anthropic), `fs.writeAllow`,
  and the shell packages the operator needs on PATH (`pkgs.glab`, `ripgrep`, `gnused`, `gawk`,
  `diffutils`, `nodejs_26`, as `layers/agency` does). OpenCode itself comes from the `opencode`
  layer, not this one.
- Keep the operator's `AGENTS.md` merge (`files."AGENTS.md"`, mergeable) written for OpenCode, not
  for the Flue roles.
- `contextEnv` is MR-shaped (`CI_PROJECT_ID`, `CI_MERGE_REQUEST_IID`, …). The operator is not
  MR-driven, so drop it here; the operator's own context comes from its prompt.
- The triggerProvider/triggers block is not needed for a non-MR session; leave it out. If a later
  milestone wants the operator to accept relay prompts, that is M3's job.

## 3. Lane files

- `agents/agency-operator/flake.nix` (new) — inputs `nixpkgs`, `kit`; `role = "operator"`; a one-line
  `description`; `extraLayerModules`:
  ```nix
  {
    inherit (kit.layers) opencode gitlab;
    devenv = import ../../layers/devenv/default.nix;
    operator-kit = import ../../layers/operator-kit/default.nix;
  }
  ```
  (`kit.layers.opencode` and `kit.layers.gitlab` come from the pin; `devenv` and `operator-kit` are
  repo-local.) This is the only place the role declares layers; `role-outputs.nix` merges
  `extraLayerModules` over its base map, so no edit there.
- `agents/agency-operator/default.nix` (new) — a module that does **not** import `role.nix`. It
  sets the agent fields `role.nix` used to set, and composes OpenCode:
  ```nix
  { layers, ... }:
  {
    agent.name = "agency-operator";
    agent.description = "Agency operator: chat-driven multi-repo orchestrator.";
    agent.avatar = let avatars = import ../avatars.nix; in avatars.operator or "";
    agent.compose = [ layers.unslop layers.operator-kit layers.gitlab layers.opencode layers.devenv ];
  }
  ```
  The agent option names are `agent.name`, `agent.description`, `agent.avatar`, `agent.compose`
  (verified in the materializer's agent schema). No `services.flue.*`.
- Keep `agent.name = "agency-operator"` and the directory name `agency-operator`; the workspace
  catalog and `rig publish` key on the agent card name.
- No `src/agent/opencode.ts`, and (under this decision) no `src/agents/operator.ts` Flue module
  either. The operator's tools are OpenCode tools (see §5), not `defineTool` tools.

## 4. Root flake wiring

- `flake.nix` — add `operator = "Agency operator: chat-driven multi-repo orchestrator.";` to `roles`.
  That yields `packages.agents-agency-operator{,-root}`, the `catalogAgents` entry, and the image.
  Add `operator-kit = import ./layers/operator-kit/default.nix;` to the root `layerModules` map so a
  `layers-operator-kit-root` package and catalog entry exist.
- Adding `opencode` to the root `layerModules` map is optional. The operator image gets it from its
  own `extraLayerModules`.
- New check `agency-operator-opencode`:
  - `opencode`, `devenv`, `gitlab`, `operator-kit` in `operator/compose.json`.
  - `opencode` absent, and `devenv` present, in `developer/compose.json`.
  - `services.flue` **absent** from `operator/services.json`; `services.opencode.work.kind == "acp"`.
  - `harness.json` in the operator root has `mode == "service"`.
  - No `FLUE_AGENT_MODULE` anywhere in the operator root: `! grep -rq FLUE_AGENT_MODULE operator/`.
  - The developer root still has `services.flue` (guard against a shared-layer regression).

## 5. Consequence for the TS lane (call it out, do not silently absorb)

"OpenCode is the runtime" means there is no Flue agent module for the operator. Lane B
(`operator-role-and-acl`, and the epic plan on !38) currently says: add `src/agents/operator.ts`, put
`operator` in the ACL table, and rely on `role.nix` reading `FLUE_AGENT_MODULE`. Under this decision:

- No `src/agents/operator.ts`. The operator's behaviour is the OpenCode config plus its tools.
- The operator ACL does **not** produce `defineTool` tools. Whatever the operator may do is an
  OpenCode tool under `agent.tools` (mapped into `.opencode/tools/*.ts` and `opencode.json`). The
  ACL table in `src/tools/acl.ts` is a Flue-Tool concept; the operator needs its own tool surface.
- The identity, `@kit-operator` mention, session name, and `ensure-agent-members` Owner grant are
  unchanged, except the operator no longer resolves an agent module over Flue.

This is an epic-level change. Note it on the epic MR (!38) and get the SPEC's M1 line ("Flue remains
the agent module; OpenCode is a tool") corrected before lane B is written. Do not implement lane B
from the current epic text.

## 6. Acceptance

- [ ] `nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-operator-opencode'` passes.
- [ ] `nix build --no-link --print-out-paths '.#packages.x86_64-linux.agents-agency-operator'` and
      `…-root` both evaluate.
- [ ] Operator `compose.json` has `opencode`, `devenv`, `gitlab`, `operator-kit`; developer does not
      gain `opencode`.
- [ ] Operator root has no `services.flue`, no `FLUE_AGENT_MODULE`, `services.opencode` is the work
      service, and `harness.json` is service mode.
- [ ] A session started from the image runs OpenCode's ACP and answers a prompt (needs the operator's
      OpenCode tool surface, §5).
- [ ] `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest`, no
      `scripts/ci-publish-agents.sh` edit.

## Notes on files the scaffolder listed

- `agents/avatars.nix` — add the `operator` entry if the avatar URL is ready; `role.nix` reads
  `avatars.${role} or ""` and the lane module reads the same key, so a missing entry is an empty
  avatar, not a failure. The avatar pin itself is lane B's (`src/agents/identities.ts` +
  `scripts/fetch-agent-avatars.ts`).
- `agents/role-outputs.nix` — no change; it merges `extraLayerModules` over its base map.
- Root `flake.nix` input — no new `kit` input; `opencode` and `gitlab` are already in `kit.layers`.

## Sequencing note

The image only runs correctly once the operator's OpenCode tool surface exists (§5). Land this task
and the TS lane on the same branch, or land the tool surface first. Do not publish-and-run this alone.
