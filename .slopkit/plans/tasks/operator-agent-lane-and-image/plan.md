---
title: Operator agency lane, layer compose, and published image
status: "status::draft"
kind: task
parent: operator-role
spec: operator-agent
source_mr_iid: 38
split_from_mr_iid: 38
mr_iid: 42
---
Parent epic: `operator-role` (MR !38). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M1 (source MR !36).

**Human decisions (2026-10-12, MR notes):**
1. OpenCode is the operator's work layer. No Flue process in the operator session.
2. Only the operator's tools move out of Flue into a shared module, and that work is a **separate
   task MR**, not this one.

So this MR is the **Nix lane only**: the operator agent directory, its layer compose, root wiring,
the published image, and the check that pins "OpenCode runs, Flue does not". The shared tool core and
the OpenCode adapters live in the sibling task (split by the scaffolder; see the MR note that asked
for it). This lane's image runs OpenCode with the tool surface that sibling task supplies; until it
lands, the operator can chat but has no agency tools. Say that plainly in the MR description so no one
mislabels the image as complete.

These overturn the SPEC's M1 line ("Flue remains the agent module; OpenCode is a tool … not a second
runtime") and the epic plan's "Flue stays the agent module" note on !38. Both need the same
correction on the epic; a `kit::task` should not absorb a spec-level change silently.

**Goal:** `agents/agency-operator/` runs OpenCode's ACP as its work service, with no Flue process, no
`FLUE_AGENT_MODULE`, and no `@flue/*`; the root flake exposes the operator package/check with no
special-casing; `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest`.

**Files:** `layers/operator-kit/default.nix` (new), `agents/agency-operator/flake.nix` (new),
`agents/agency-operator/default.nix` (new), `flake.nix` (root). `agents/role-outputs.nix` and
`scripts/ci-publish-agents.sh` need no change.

## 1. What the runtime does (verified in the pinned rig)

Traced in `slopkit/rig` (`modules/agent/lib.nix`, `materialize.nix`,
`runtime-rs/…/session_services.rs`, `harness_runner.rs`):

- `collectServices` keeps the **last** service with `work` in resolved compose order and sets
  `work = null` on the rest. With only `opencode` composed, its ACP block is the work service.
  (Correction to the developer's note: the services map is a `BTreeMap`, name-sorted, so compose
  order decides which service *keeps* `work`; `primary_work_service` just returns that one. The
  reliable override, if Flue were kept, is `agent.services.flue.work = { … }`.)
- `harness.json` `{ mode = "service" }` is written whenever any service has `work`. Not Flue-specific.
- `harness_runner` finds the ACP work service, connects, and posts the prompt. No Flue needed.
- `layers/opencode` generates `opencode.json` with `model` + `provider` from the composed `models`,
  `tools` from `agent.tools`/layer `tools`, and `skills`. `services.opencode` runs
  `bash ./harness/opencode/acp.sh` → `opencode acp`. `pkgs.opencode` is on PATH.
- A service whose `work` is stripped still runs and keeps its `ready` probe; `start_session_services`
  rolls back every service if one fails to become ready. That is why the operator composes no `flue`
  at all rather than a stripped sidecar.

## 2. Why the lane needs its own toolkit layer

`role.nix` composes `unslop` + `agency`, and `layers/agency` declares `compose = [ layers.flue
layers.git ]`, injects `services.flue.env.FLUE_DB_MODULE`, and installs `@slopkit/agency` with
`--omit=peer`, so `@flue/*` and `nodejs` come from the `flue` layer. There is no way to compose a
layer for its packages while dropping its services (`mergeService` overrides fields; a null-command
service throws). So the operator gets its own layer.

`layers/operator-kit/default.nix` — `layers/agency` with the Flue parts removed:

- `compose = [ layers.git ];` (no `flue`).
- Drop `services.flue.env.FLUE_DB_MODULE`, the `@slopkit/agency` npm package, and the Flue-only
  secrets `FLUE_DATABASE_URL` / `FLUE_MODEL`.
- Keep `GITLAB_TOKEN`, `GITLAB_WEBHOOK_TOKEN`, `GITLAB_HOST` (default `gitlab.techtailors.net`),
  `KIT_MEMORY_GROUP` (default `slopkit`), `DEEPSEEK_API_KEY`, optional `OPENAI_API_KEY` /
  `ANTHROPIC_API_KEY`.
- Keep `models.default = "deepseek/deepseek-chat"` and the DeepSeek provider, so OpenCode's
  `opencode.json` gets a model and provider.
- Keep the sandbox network allow list (GitLab host, DeepSeek, OpenAI, Anthropic), `fs.writeAllow`,
  and the shell packages `pkgs.glab`, `ripgrep`, `gnused`, `gawk`, `diffutils`, `nodejs_26`.
- `AGENTS.md`: an operator-facing file (OpenCode runtime, no Flue, say which project before acting),
  not `layers/agency/AGENTS.md`.
- Drop `contextEnv` (MR-shaped) and the triggerProvider/triggers (M3's concern).
- The OpenCode `tools.*.source` entries are added by the sibling tool task, not here.

## 3. Lane files

- `agents/agency-operator/flake.nix` (new) — copy `agents/agency-developer/flake.nix`: inputs
  `nixpkgs`, `kit`; `role = "operator"`; a one-line `description`; `extraLayerModules`:
  ```nix
  {
    inherit (kit.layers) opencode gitlab;
    devenv = import ../../layers/devenv/default.nix;
    operator-kit = import ../../layers/operator-kit/default.nix;
  }
  ```
  `role-outputs.nix` merges `extraLayerModules` over its base map, so no edit there.
- `agents/agency-operator/default.nix` (new) — does **not** import `role.nix` (which composes
  `agency` → `flue`). Agent option names are `agent.name`, `agent.description`, `agent.avatar`,
  `agent.compose` (verified in the materializer's agent schema):
  ```nix
  { layers, ... }:
  let avatars = import ../avatars.nix;
  in {
    # Dotted option names (`agent.compose`), not `agent = { … }` — a role module
    # passed directly as `agentModules` must not define `agent.agent`.
    agent.name = "agency-operator";
    agent.description = "Agency operator: chat-driven multi-repo orchestrator.";
    agent.avatar = avatars.operator or "";
    # `operator-kit` is last so its `GITLAB_HOST` default wins over
    # `layers.gitlab`'s: `secretspecExtends` follows resolved compose order.
    agent.compose = [
      layers.unslop
      layers.gitlab
      layers.opencode
      layers.devenv
      layers.operator-kit
    ];
  }
  ```
- Keep the directory name `agency-operator`; the workspace catalog and `rig publish` key on the agent
  card name. No `services.flue.*`, no `FLUE_AGENT_MODULE`.
- No `src/agent/opencode.ts`, and no `src/agents/operator.ts` (OpenCode is the runtime; the tool
  surface is the sibling task's).

## 4. Root flake wiring

- `flake.nix` — add `operator = "Agency operator: chat-driven multi-repo orchestrator.";` to `roles`.
  That yields `packages.agents-agency-operator{,-root}`, the `catalogAgents` entry, and the image.
- Add `operator-kit = import ./layers/operator-kit/default.nix;` and `opencode` to the root
  `layerModules` map, so a `layers-operator-kit-root` package and catalog entry exist. `opencode` is
  **required**, not optional: `catalogAgents` evaluates every role's `default.nix` against the root
  `layerModules`, so `layers.opencode` must resolve there or the whole root flake fails to evaluate.
- New check `agency-operator-opencode` (assert against `compose.json` / `services.json`):
  - `opencode`, `operator-kit` in `operator/compose.json`; `opencode` absent in `developer/compose.json`.
  - `services.flue` **absent** from `operator/services.json`; `services.opencode.work.kind == "acp"`.
  - `harness.json` in the operator root has `mode == "service"`.
  - `! grep -rq FLUE_AGENT_MODULE <operator root>`.
  - Developer root still has `services.flue.command == ["flue-agent-server"]` (shared-layer regression).
  - The OpenCode tool files (`operator/.opencode/tools/*.ts`) are asserted by the sibling tool task's
    check, not this one, since that task owns the sources.

## 5. Acceptance

- [ ] `nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-operator-opencode'` passes.
- [ ] `nix build --no-link --print-out-paths '.#packages.x86_64-linux.agents-agency-operator'` and
      `…-root` both evaluate.
- [ ] Operator `compose.json` has `opencode` and `operator-kit`; developer does not gain `opencode`.
- [ ] Operator root has no `services.flue`, no `FLUE_AGENT_MODULE`, `services.opencode` is the work
      service, and `harness.json` is service mode.
- [ ] `publish-agents` publishes `repo.slopkit.dev/agency-operator:latest` with no
      `scripts/ci-publish-agents.sh` edit.
- [ ] A session from the image runs OpenCode and answers a prompt (needs the sibling tool task for
      the tool surface; the chat path alone proves the runtime).

## 6. SPEC and epic correction

The human asked to keep this as a task here rather than split it off: the SPEC's M1 wording and the
epic's service note on !38 contradict this lane and the sibling tool task, and the correction is
tracked as this small item in the operator plan set, not as an !38 edit.

- [ ] Update `.slopkit/specs/operator-agent/SPEC.md` M1: replace "Flue remains the agent module;
      OpenCode is a tool the session can drive, not a second runtime" with "OpenCode is the operator's
      runtime and work service; the operator's tools are shared between the Flue and OpenCode
      harnesses."
- [ ] Update the epic plan's service decision from "preferred: `services.opencode` beside
      `services.flue`" to "`opencode` is the work service; no Flue service in the operator session".
- [ ] Note on epic lane B: the operator is a `KitRole`, its tools reach OpenCode through the shared
      core, and its ACL row is the operator's M1 list.

## Notes on files the scaffolder listed

- `agents/avatars.nix` — add `operator` if the avatar URL is ready; the lane module reads
  `avatars.operator or ""`, so a missing entry is an empty avatar, not a failure. The pin itself is
  lane B's (`src/agents/identities.ts` + `scripts/fetch-agent-avatars.ts`).
- `agents/role-outputs.nix` — no change; it merges `extraLayerModules` over its base map.
- Root `flake.nix` input — no new `kit` input; `opencode` and `gitlab` are already in `kit.layers`.

## Sequencing

This lane produces a runnable OpenCode operator with no agency tools until the sibling task lands.
The identity/ACL work (epic lane B) must also land for the operator's `KitRole` to exist. Do not
describe the image as feature-complete before those land.

## Implementation notes (developer, 2026-10-12)

Implemented in `agents/agency-operator/{flake,default}.nix`, `layers/operator-kit/{flake.nix,default.nix,AGENTS.md}`, root `flake.nix`, and `.gitlab-ci.yml`.

- **`opencode` in the root `layerModules` map is required, not optional.** My first pass followed the
  plan's "optional" note and would have failed: `catalogAgents` (`flake.nix`) evaluates every role's
  `default.nix` against the root `layerModules`, so `layers.opencode` must resolve there or the whole
  root flake fails to evaluate. Plan and epic corrected.
- **Role modules must use dotted `agent.*` option names.** My first pass wrote
  `agent = { name = …; compose = …; }`, which defines the non-existent option `agent.agent`; CI's
  check caught it. `role.nix`'s nested form works only because it is consumed through `imports`.
- **Compose order puts `operator-kit` last** so its `GITLAB_HOST` default (`gitlab.techtailors.net`)
  wins over `layers.gitlab`'s `gitlab.com`: `secretspecExtends` follows resolved compose order, and
  `gitlab` would otherwise override `operator-kit`. Plan updated to match the code.
- **The check was added to the `flake-checks` CI job.** A check that no job builds is not a check;
  the job previously ran only `agency-session-tools` and `agency-steward-layers`.
- **The "no Flue" assertion reads artifacts, not the tree.** A recursive `grep FLUE_AGENT_MODULE` over
  the root matches any doc that merely *mentions* the variable, so the check asserts `services.json` /
  `compose.json` / `harness.json` via jq plus the secretspec `extends` chain and the `operator-kit`
  scope. (`skills/flue/SKILL.md` is absent from the operator root anyway: the lane composes no `flue`.)

### Deferred, called out rather than absorbed

- **Operator session state has no Flue DB.** Dropping `flue` also drops `FLUE_DB_MODULE` and the
  Postgres session store the other roles use. Where operator conversation state lives is an M2
  question (`agencyOperatorSessionName`); "no Flue" must not read as "DB state for free".
- **The published image has no avatar.** `agents/avatars.nix` has no `operator` key yet, so
  `avatars.operator or ""` yields a blank avatar. The Micah pin is lane B's
  (`src/agents/identities.ts` + `scripts/fetch-agent-avatars.ts`).
- **`opencode` compiling `.opencode/tools/*.ts`.** `layers/opencode` copies the plugin's
  `node_modules` into `.opencode/node_modules` and relies on OpenCode's loader to resolve
  `@opencode-ai/plugin` imports in the generated tool files. The sibling tool task should confirm
  whether a `bun install`/`npm install` step is needed in the tools dir at session init (the shape
  `slopkit/rig`'s own `scripts/run-deepwriter.sh` uses) rather than discover it live.

### Verification

This sandbox has no nix evaluator (`devenv shell` fails with `the group 'nixbld' specified in
'build-users-group' does not exist`), so the acceptance builds were **not** run locally. Verified by
source review against pinned `slopkit/rig@8e8d34f` (agent and layer option names, `resolveCompose`
landing the resolved list in `compose.json`, `services.json` omitting null `work`, `layers/opencode`
declaring the only work service), plus the check's jq/shell assertions run against simulated
materialized artifacts — including negative cases (Flue reappears in compose, `opencode` missing, a
second work service, a Flue secret in the `operator-kit` scope, Flue in the `extends` chain).

CI is the executing gate. Pipeline #15604 built every operator derivation
(`kit-agent-agency-operator{,-root,-packages,-init-home}`) and failed only on this MR's own check,
which is how the `agent.agent` bug was found — `publish-agents`' MR dry-run builds
`agency-developer` only, so nothing else would have evaluated this module.
