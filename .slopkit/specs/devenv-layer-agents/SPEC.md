# Add the devenv layer to developer and tester

**What to build:** The developer and tester agent images compose the published
`devenv` layer, so those sessions can enter a cloned project's dev environment
(`devenv shell`) and run its checks instead of hand-installing toolchains. The
layer's guidance reaches the agents, and a flake check proves it.

**Source:** `https://repo.slopkit.dev/layers/devenv@latest` (card and
`flake.tar.gz`).

## Delivery shape

- Size: tiny
- Shape: single task
- Rationale: one coherent wiring change across layer config, two role flakes,
  and one check. No epic, no fan-out.

## The layer

Standalone layer (no `compose`, no secrets). What it contributes:

- `packages = [ pkgs.devenv ]`.
- `files.".config/nix/nix.conf"` — `experimental-features = nix-command flakes`,
  substituters `cache.slopkit.dev/slopkit` then `cache.nixos.org`.
- `files."AGENTS.md"` (mergeable) — tell the agent to `devenv shell` in the
  project and not hand-install toolchains.
- `sandbox.network.allow` for the caches, GitLab, and GitHub.
- `sandbox.fs.writeAllow = [ "$HOME" "/workspace" ]`.
- `lifecycle.keepPaths` for `.cache/devenv`, `.local/share/devenv`,
  `.local/state/devenv`.

Note: the layer's `AGENTS.md` starts with `# devenv`, not the `# kit:layer:<name>`
marker the agency layers use. Do not rely on that marker in the check.

## What to build

1. **Source the layer.** Reference the published layer's flake (pinned flake
   input) and expose it as a layer module named `devenv`. Do not vendor the
   four files into this repo. If a pinned input is not workable, fall back to a
   local `layers/devenv/` copy and say so in the MR.
2. **Compose it.** Add `devenv` to the layer modules in the root `flake.nix` and
   in `agents/role-outputs.nix`, and add `layers.devenv` to
   `agents/agency-developer/default.nix` and `agents/agency-tester/default.nix`.
   Every other role stays unchanged.
3. **Make sure they know.** The layer's `AGENTS.md` is merged into the
   materialized agent instructions. Add one sentence to the developer and tester
   instructions (`src/agents/developer.ts`, `src/agents/tester.ts`) pointing at
   `devenv shell` for the project's own checks, so the guidance is not buried.
4. **Check it.** Add an `agency-devenv-layers` flake check (same shape as
   `agency-guardian-layers`): developer and tester `compose.json` include
   `devenv`; the devenv AGENTS.md text is present in their `AGENTS.md`; no other
   role composes it; the `nix.conf` file is in the root.
5. **Note the publish path.** `publish-agents` already fires on `layers/**/*`
   and `agents/**/*` changes, so the MR gets a `nix build` dry run.

## Out of scope

- The legacy `agent-devenv/` tree (dead relay-sandbox code).
- Adding `devenv` to planner, reviewer, scaffolder, documenter, steward, or
  guardian.
- Moving the layer into `slopkit/rig` (`kit.layers.devenv`). Do that as a
  follow-up if this repo should stop referencing the registry directly.
- Changing `devenv.nix` at the repo root (monorepo DX only).

## Files (starting points)

- `flake.nix` — layer modules, checks.
- `agents/role-outputs.nix` — shared layer modules.
- `agents/agency-developer/{flake.nix,default.nix}`.
- `agents/agency-tester/{flake.nix,default.nix}`.
- `src/agents/developer.ts`, `src/agents/tester.ts` — instructions.
- `flake.lock`, `AGENTS.md` — refresh/record.

## Acceptance

- [ ] `agency-developer` and `agency-tester` `compose.json` include `devenv`;
      no other role's does.
- [ ] Materialized developer and tester `AGENTS.md` contain the devenv guidance
      (`devenv shell`, do not hand-install toolchains).
- [ ] `~/.config/nix/nix.conf` with `experimental-features = nix-command flakes`
      and the slopkit substituter is present in both images.
- [ ] `devenv` is on `PATH` in both images (`devenv --version`).
- [ ] `nix flake check` passes; `nix build ./agents/agency-developer#default` and
      `#root` pass; same for tester.
- [ ] `npm run check:types`, `npm run lint`, `npm test` pass.
- [ ] `agents/agency-guardian`, `-reviewer`, `-planner`, `-scaffolder`,
      `-documenter`, `-steward` builds are unchanged.

## Verify

- Flake check `agency-devenv-layers` covering the compose and AGENTS.md
  assertions above.
- Publish dry run (developer build + `compose.json`).
- Manual: `devenv shell` resolves a project `devenv.nix` from a session image.

## Open questions

1. Title says all agents, the brief says developer and tester. The spec keeps it
   to developer and tester — is reviewer (or anyone else) also expected?
2. Preferred source: a pinned flake input to
   `https://repo.slopkit.dev/layers/devenv@latest/flake.tar.gz` (this spec), a
   local copy under `layers/devenv/`, or first land it in `slopkit/rig` as
   `kit.layers.devenv` and compose that?
