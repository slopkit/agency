---
title: Five role flakes leave the Nix formatting expect list
kind: spec
mr_iid: 402
---
# Five role flakes leave the Nix formatting expect list

Guardian review, 2026-12-26, on main `7192ccc`. The protector layout is current: `.protector/stack.nix`, `.protector/expect.nix`, and the generated `.protector/flake.nix` and `.protector/flake.lock` are in place, no legacy root file remains, and every pin in the stack matches the generated flake and lock. So today's work is the backlog.

The 2026-12-23 review (!382, fixed in a later task) removed five entries. `.protector/expect.nix` now holds 11 entries, all `nixfmt/nixfmt`. All are minor: nixfmt rewrites layout and preserves the syntax tree, so no entry hides a behavior fault. This spec takes the five remaining role flakes that carry the most layer wiring, including the fetched security skills, browser and dev-shell layers, and GitLab and research layers. The other six entries stay for a later review.

## Problem Statement

Every Nix edit in a drifted file mixes two layouts in one diff. The 11 remaining entries sit in small files, but they are the role flakes and role modules that wire every agent image, and each one is edited whenever a role gains or drops a layer. In each of the five selected files the layer list is the part a reviewer checks, and a layout change inside that list hides which layer moved or disappeared.

Because the entries are suppressed, a formatting check stays blocked from going green on this tree; each day of edits grows the drift.

## Solution

Those five role flakes are reformatted with the nixfmt the protector stack pins, and their five `.protector/expect.nix` entries are deleted. No new suppression replaces an old one, and the other six entries stay exactly as they are. Reformatting preserves each file's meaning, so each agent image composes the same layers and inputs as it does today.

## User Stories

1. As a reviewer of a change to a role's layer list, I want the role flake in one canonical style, so the diff shows only the layer someone added or removed.
2. As a maintainer changing which fetched security skill a role composes, I want the surrounding flake free of layout noise, so the changed skill line stands alone in the diff.
3. As the next guardian, I want each review to clear the largest remaining formatting entries, so the backlog reaches zero without one giant reformat merge.

## Implementation Decisions

All five entries share the policy `nixfmt/nixfmt`. Their guessed consequence is minor: review noise and a blocked format check, not a behavior fault. They are ranked by how much layer wiring a reviewer reads in each file, with file size as the tie-breaker for the roles that share the same shape.

### 1. `nixfmt/nixfmt`, subject [agents/agency-developer/flake.nix](../../../agents/agency-developer/flake.nix), digest `09dc230a3a3bff4b133fd196d3b59ac2e4a39ef10ce51942b680d98b9b135ec8`

- **Expect entry:** `.protector/expect.nix` line 3.
- **Consequence:** highest of the remaining entries. It is the largest flake left, wiring nine extra layer modules for the developer role, including the browser, Chromium, dev-shell, fetched security skills, and fetched writing skills.
- **Refactor:** run nixfmt over [agents/agency-developer/flake.nix](../../../agents/agency-developer/flake.nix) and accept its layout. Inputs, role description, and every extra layer module stay as they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer reported by `protector check`, its expect entry is deleted, no unexpected violation replaces it, and the flake evaluates to the same agent outputs.

### 2. `nixfmt/nixfmt`, subject [agents/agency-reviewer/flake.nix](../../../agents/agency-reviewer/flake.nix), digest `ec6636fffbb9b68d7dabcf0e8f11059e8169ac1d17749b32f431ff90bc4f6383`

- **Expect entry:** `.protector/expect.nix` line 9.
- **Consequence:** minor to medium for review safety. The reviewer flake wires six extra layer modules, including the browser, Chromium, and two fetched security and review skills the reviewer relies on to gate merges.
- **Refactor:** run nixfmt over [agents/agency-reviewer/flake.nix](../../../agents/agency-reviewer/flake.nix) and accept its layout. Inputs, role description, and every extra layer module stay as they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer reported, its expect entry is deleted, no unexpected violation replaces it, and the flake evaluates to the same agent outputs.

### 3. `nixfmt/nixfmt`, subject [agents/agency-janitor/flake.nix](../../../agents/agency-janitor/flake.nix), digest `906d7b21ab5c5e39261c6ce86adbffa0e37df0cea014f45641129a93cf9e5505`

- **Expect entry:** `.protector/expect.nix` line 7.
- **Consequence:** minor to medium. The janitor flake wires five extra layer modules, including the dev-shell layer and the fetched security checklist skill, and the list is read when the janitor's survey tooling changes.
- **Refactor:** run nixfmt over [agents/agency-janitor/flake.nix](../../../agents/agency-janitor/flake.nix) and accept its layout. Inputs, role description, and every extra layer module stay as they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer reported, its expect entry is deleted, no unexpected violation replaces it, and the flake evaluates to the same agent outputs.

### 4. `nixfmt/nixfmt`, subject [agents/agency-steward/flake.nix](../../../agents/agency-steward/flake.nix), digest `ad4b42bda9d67533e62b142f6f339d5353ae1f8ecb3bdf6e54e32ffcfbb7f725`

- **Expect entry:** `.protector/expect.nix` line 12.
- **Consequence:** minor to medium. The steward flake wires five extra layer modules, including the GitLab layer and the fetched research skill, and the list is read when the steward's daily review scope changes.
- **Refactor:** run nixfmt over [agents/agency-steward/flake.nix](../../../agents/agency-steward/flake.nix) and accept its layout. Inputs, role description, and every extra layer module stay as they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer reported, its expect entry is deleted, no unexpected violation replaces it, and the flake evaluates to the same agent outputs.

### 5. `nixfmt/nixfmt`, subject [agents/agency-planner/flake.nix](../../../agents/agency-planner/flake.nix), digest `6972067cd7ac68795b57f55ee79d10eab0a5d511971e65dcd79ea1348cfc7714`

- **Expect entry:** `.protector/expect.nix` line 8.
- **Consequence:** minor. The planner flake wires three extra layer modules, including the fetched security checklist skill, and its list is read when planning scope or the security skill changes.
- **Refactor:** run nixfmt over [agents/agency-planner/flake.nix](../../../agents/agency-planner/flake.nix) and accept its layout. Inputs, role description, the attribute order of the role arguments, and every extra layer module stay as they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer reported, its expect entry is deleted, no unexpected violation replaces it, and the flake evaluates to the same agent outputs.

## Testing Decisions

No new automated tests: a pure reformat has no behavior to assert. The proof is the project's `protector:check` job on the MR pipeline, plus `flake-checks` (the Nix checks that materialize the agents and layers) to show evaluation is unchanged. Where the CI result does not settle it, run the protector wrapper from `devenv shell` and confirm the five findings are gone, the five expect entries are deleted, `.protector/expect.nix` still holds six entries, and no unexpected violation appears. Testers should check for regressions on a running MR pipeline and confirm the diff touches only layout in the five files.

## Out of Scope

- The remaining six `nixfmt/nixfmt` expect entries: the documenter and scaffolder role flakes, the documenter and scaffolder role modules, the indexer role flake, and the protector layer module.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix` pins or the generated `.protector/flake.nix` and `.protector/flake.lock` inputs.
- Any edit to the five files beyond what nixfmt produces.
- Adding, relaxing, or re-silencing any expect entry.

## Further Notes

All 11 entries share one policy and one consequence class, so the ranking is a priority order, not a claim that any entry hides a bug. The five were chosen by wiring weight and file size because the sandbox has no Nix store to run nixfmt 1.5.0 for an exact line-drift count.
