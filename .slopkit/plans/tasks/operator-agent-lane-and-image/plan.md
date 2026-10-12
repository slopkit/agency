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

**Outcome:** `agents/agency-operator/` exists with `opencode` + `devenv` + `gitlab` composed on top of `role.nix`'s `unslop` + `agency`, the root flake exposes the operator package/check with no special-casing, and `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest`.

**Files:** `agents/agency-operator/flake.nix` (new), `agents/agency-operator/default.nix` (new), `agents/avatars.nix`, `flake.nix` (root).

## 1. Lane files

- `agents/agency-operator/flake.nix` (new) — copy the `agents/agency-tester/flake.nix` shape: inputs `nixpkgs`, `kit`; `role = "operator"`; a one-line `description`; `extraLayerModules` set to

  ```nix
  {
    inherit (kit.layers) opencode gitlab;
    devenv = import ../../layers/devenv/default.nix;
  }
  ```

- `agents/agency-operator/default.nix` (new) — `imports = [ (import ../role.nix { role = "operator"; description = …; }) ]` plus `agent.compose = [ layers.opencode layers.devenv layers.gitlab ];`.
- Keep `agent.name = "agency-${role}"` from `role.nix`; the directory name must stay `agency-operator` (the `rig push`/publish greps depend on it). Do not rename.
- A one-line comment recording the OpenCode service decision (below) so the choice is visible at the call site.
- No `src/agent/opencode.ts`. Flue stays the agent module; OpenCode is composed as a layer exactly as the tester composes `agent-browser`.

## 2. Root flake wiring

- `flake.nix` — add `operator = "…"` to the `roles` attrset (~line 26) so `packages.agents-agency-operator{,-root}`, the `catalogAgents` workspace entry, and `publish-agents` all pick it up with no special-casing.
- Add `opencode = kit.layers.opencode;` to the root `layerModules` map (it inherits several `kit.layers` today; `opencode` is not among them).
- New `checks` entry `agency-operator-opencode`: asserts `opencode`, `devenv`, `gitlab` in `operator/compose.json`; `opencode` absent from `developer/compose.json`; the `services.opencode` presence/absence matching the decision below; and `.services.flue.env.FLUE_AGENT_MODULE` still endswith `/src/agents/operator.ts`.
- `agents/role-outputs.nix` — no change expected (`opencode` arrives via `extraLayerModules`). Touch only if a new root input turns out to be needed; it should not be, `opencode` is already in `kit.layers`.
- `scripts/ci-publish-agents.sh` — no change. `./rig publish --all` walks every `agency-*` directory.

## 3. The OpenCode service question — settle, do not discover live

`layers.opencode` (pinned `slopkit/rig`, `layers/opencode/default.nix`) declares `services.opencode` unconditionally: an ACP session service on `127.0.0.1:4096` (`command = ["bash", "./harness/opencode/acp.sh"]`, `ready = { tcp = "127.0.0.1:4096"; timeoutMs = 60000; }`, `work.kind = "acp"`). The layer also provides `pkgs.opencode`, a generated `~/.config/opencode` + `.opencode` config with the plugin, and `lifecycle.keepPaths = ["~/.local/share/opencode"]`. It is not a bare CLI.

- **Preferred:** `services.opencode` runs alongside `services.flue`; the ACP service is a tool the operator drives and Flue stays the agent. The check pins this (`services.opencode` present, `FLUE_AGENT_MODULE` unchanged).
- **Fallback, only if the runtime refuses two services or ACP steals the session:** compose the layer's packages without its `services` block. This is the single renegotiation point; it changes nothing else in the epic.

DeepSeek is already `models.default` in `layers/agency/default.nix`; no model override.

## Acceptance

- [ ] `nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-operator-opencode'` passes.
- [ ] `nix build --no-link --print-out-paths '.#packages.x86_64-linux.agents-agency-operator'` and `…-root` both evaluate.
- [ ] Operator compose contains `opencode`, `devenv`, `gitlab`; the developer compose does not gain `opencode`.
- [ ] The check asserts the operator Flue service env still points `FLUE_AGENT_MODULE` at the operator agent module and that `services.opencode` matches the chosen outcome.
- [ ] `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest` with no `scripts/ci-publish-agents.sh` edit.

## Sequencing note

The operator image only *runs* once the TypeScript lane (task `operator-role-and-acl`) provides the operator agent module, because `role.nix` resolves it under `src/agents/`. Land this task and the TS task on the same branch, or land the TS task first — do not publish-and-run this alone.
