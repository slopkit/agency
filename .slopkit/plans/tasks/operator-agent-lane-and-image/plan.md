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

**Outcome:** `agents/agency-operator/` exists with the `opencode` layer composed onto `role.nix`'s
`unslop` + `agency` (+ `devenv` + `gitlab`), the root flake exposes the operator package/check with
no special-casing, and `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest`.

**Files:** `agents/agency-operator/flake.nix` (new), `agents/agency-operator/default.nix` (new),
`flake.nix` (root). `agents/role-outputs.nix` and `scripts/ci-publish-agents.sh` need no change
(verified below).

## 1. Lane files

- `agents/agency-operator/flake.nix` (new) — copy `agents/agency-developer/flake.nix`: inputs
  `nixpkgs`, `kit`; `role = "operator"`; one-line `description`; `extraLayerModules`:
  ```nix
  {
    inherit (kit.layers) opencode;
    gitlab = kit.layers.gitlab;
    devenv = import ../../layers/devenv/default.nix;
  }
  ```
  `devenv` is repo-local; `opencode` and `gitlab` come from `kit.layers`. This is the only place a
  role declares its layers — `role-outputs.nix` merges `extraLayerModules` over its base map
  (`base flue git unslop agency`), so no `role-outputs.nix` edit is needed.

- `agents/agency-operator/default.nix` (new) — `imports` `../role.nix` with
  `role = "operator"`, then `agent.compose = [ layers.opencode layers.devenv layers.gitlab ];`
  plus the Flue-work override from §3.

- Keep `agent.name = "agency-${role}"` (from `role.nix`). The directory **must** stay
  `agency-operator`; the workspace catalog and `rig publish` key on the agent card name.
- A one-line comment at the `services.flue.work` override recording the §3 decision.
- No `src/agent/opencode.ts`. Flue stays the agent module; OpenCode is composed as a layer the
  same way the tester composes `agent-browser`.

## 2. Root flake wiring

- `flake.nix` — add `operator = "Agency operator: chat-driven multi-repo orchestrator.";` to the
  `roles` attrset. That is all that is required: it yields
  `packages.agents-agency-operator{,-root}`, the `catalogAgents` entry, and the `publish-agents`
  image, with no branching.
- **Optional, not required:** adding `opencode = kit.layers.opencode;` to the root `layerModules`
  map only produces a `layers-opencode-root` package and a `rig.layers` catalog entry. The operator
  image gets `opencode` from its own `extraLayerModules` either way. Add it only if a layer-root
  package is wanted; skip otherwise. (The scaffolder's claim that `opencode` is absent from root
  `layerModules` is true, but it is harmless — the agent flake supplies its own.)
- New `checks` entry `agency-operator-opencode` (assert against `compose.json` / `services.json`
  like the existing checks): `opencode`, `devenv`, `gitlab` in `operator/compose.json`; `opencode`
  absent from `developer/compose.json`; and the two Flue assertions from §3.
- `agents/role-outputs.nix`, `scripts/ci-publish-agents.sh` — no change.

## 3. The OpenCode service question — settled from the runtime source, not guessed

`layers.opencode` (pinned `slopkit/rig`) declares `services.opencode` **with a `work` block**:
`work.kind = "acp"`, `ready = { tcp = "127.0.0.1:4096"; timeoutMs = 60000; }`. `services.flue`
declares `work = { kind = "http"; url = "…/v1/prompt"; replay = true; }`. These are the only two
work services any layer declares today, so the operator is the first agent with two.

The materializer (`slopkit/rig`, `modules/agent/lib.nix`, `collectServices`) resolves this
deterministically: it computes `lastWork` = the **last work-service in resolved compose order**,
then sets `work = null` on every other service. `resolveCompose` emits dependencies before the
layer that declares them, and the module system concatenates the two `agent.compose` lists, so the
effective order ends `… flue … agency … opencode devenv gitlab`. **`opencode` is last, so with a
naive compose its ACP block wins and `services.flue.work` is stripped** — the session would post
prompts to OpenCode's ACP loop, not Flue. That contradicts the spec ("Flue remains the agent
module; OpenCode is a tool").

There is no way to drop a composed layer's service: `mergeService` overrides fields but a service
whose `command` resolves to null throws. So the decision is:

- **Chosen: keep Flue as the work service and compose OpenCode for its CLI/config/plugin.** In the
  operator's agent overlay set
  ```nix
  agent.services.flue.work = { kind = "http"; url = "http://127.0.0.1:3583/v1/prompt"; replay = true; };
  ```
  Agent-level overlay is folded last and non-null `work` wins, so `lastWork = flue`; OpenCode's
  `work` is stripped while `services.opencode` still runs *without* a work role (its
  `ready.tcp` probe still applies). Mirror the exact url/`replay` from the pinned `layers/flue`;
  if the pin changes that url the check below catches a drift indirectly, so also assert the
  composed `services.json` shows `services.flue.work.kind == "http"`.
- **Fallback, only if the sidecar proves hostile in a live session:** stop composing the `opencode`
  layer and instead compose only its packages/config (e.g. a thin local module that takes
  `pkgs.opencode` + the generated `~/.config/opencode`). This drops `services.opencode` entirely.
  This is the single renegotiation point and it changes nothing else in the epic.

DeepSeek is already `models.default` in `layers/agency/default.nix`; no model override.

### Sidecar risk to record (do not paper over)

When `services.opencode` keeps its `ready.tcp` probe, `start_session_services` waits on it during
startup; if the ACP process exits or never binds within 60s, the whole start **rolls back and the
operator session fails to start even though Flue is healthy**. `services.opencode` also gets an
ephemeral-port rebind at start (the declared `4096` is not a fixed contract), so anything reading
`4096` is reading a stale field. If this bites in practice, take the fallback above. Note it in the
check's comment so a future reader knows why the override exists.

## 4. Acceptance

- [ ] `nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-operator-opencode'` passes.
- [ ] `nix build --no-link --print-out-paths '.#packages.x86_64-linux.agents-agency-operator'` and
      `…-root` both evaluate.
- [ ] Operator `compose.json` contains `opencode`, `devenv`, `gitlab`; developer `compose.json`
      does not gain `opencode`.
- [ ] Operator `services.json` has `services.opencode` present and
      `services.flue.work.kind == "http"` with `FLUE_AGENT_MODULE` still ending
      `/src/agents/operator.ts`.
- [ ] `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest` with no
      `scripts/ci-publish-agents.sh` edit.

## Notes on files the scaffolder listed

- `agents/avatars.nix` — optional here. `role.nix` reads `avatars.${role} or ""`, so a missing
  `operator` entry yields an empty avatar, not a failure. The avatar URL is the TS lane's concern
  (`src/agents/identities.ts` + `scripts/fetch-agent-avatars.ts`); add the `avatars.nix` line in
  whichever lane lands the avatar, not necessarily this one.

## Sequencing note

The operator image only *runs* once the TypeScript lane (task `operator-role-and-acl`) provides
`src/agents/operator.ts`, because `role.nix` resolves `FLUE_AGENT_MODULE` under `src/agents/`.
Land this task and the TS task on the same branch, or land the TS task first — do not
publish-and-run this alone.
