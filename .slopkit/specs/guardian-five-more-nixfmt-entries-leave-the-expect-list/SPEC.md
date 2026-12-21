---
title: Five more Nix formatting entries leave the expect list
kind: spec
mr_iid: 370
---
# Five more Nix formatting entries leave the expect list

Guardian review, 2026-12-21, on main `f50064d`. The protector layout is current
(`.protector/stack.nix`, `.protector/expect.nix`, and the generated flake are in
place, with no legacy root files and the stack pins matching the generated
flake), so today's work is the backlog.

The 2026-12-20 review (!358, fixed in !359) removed the five largest entries.
`.protector/expect.nix` now holds 21 entries, all `nixfmt/nixfmt`. All are
minor: nixfmt rewrites layout and preserves the syntax tree, so no entry hides
a behavior fault. This spec takes the five with the largest measured drift and
leaves the other 16 for a later review.

## Problem Statement

Every Nix edit in a drifted file mixes two layouts in one diff. On this tree
the remaining drift is small, from 3 to 10 changed lines per file under nixfmt
1.5.0, but the five largest are concentrated in the operator and guardian role
wiring: the operator skill layer (10 lines), the operator and guardian agent
flakes (8 lines each), and the planner and guardian agent default modules
(6 lines each). A reviewer checking a change to those files still sees layout
churn beside the real edit.

Because the entries are suppressed, a formatting check stays blocked from going
green on this tree; each day of edits grows the drift.

## Solution

Those five files are reformatted with the nixfmt the protector stack pins, and
their five `.protector/expect.nix` entries are deleted. No new suppression
replaces an old one, and the other 16 entries stay exactly as they are.
Reformatting preserves each file's meaning, so agents, layers, and checks
behave as they do today.

## User Stories

1. As a reviewer of a change to the operator's skill layer or the operator and
   guardian role flakes, I want those files in one canonical style, so the diff
   shows only the edits someone made.
2. As a maintainer reading a change to a role's compose list, I want the layout
   noise gone, so the layer list is readable without scanning past reflow.
3. As the next guardian, I want each review to clear the largest formatting
   entries, so the backlog reaches zero without one giant reformat merge.

## Implementation Decisions

All five entries share the policy `nixfmt/nixfmt`. Their guessed consequence is
minor: review noise and a blocked format check, not a behavior fault. Ranked by
measured drift on this tree under nixfmt 1.5.0:

### 1. `nixfmt/nixfmt`, subject [layers/operator-skills/default.nix](../../../layers/operator-skills/default.nix), digest `1680cbf8b08f891a7488aea737d5b7557f1b18a4cc9a5c2a108905b3b481736e`

- **Consequence:** highest of the remaining entries. Its 10 changed lines are
  the largest drift left, and the file enumerates the operator's skill
  inventory, which is edited whenever the skill set changes.
- **Refactor:** run nixfmt over [layers/operator-skills/default.nix](../../../layers/operator-skills/default.nix)
  and accept its layout. The `localSkills` helper binding and the skill
  mappings keep the same values.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported by `protector check`, its expect entry is deleted, no unexpected
  violation replaces it, and the layer evaluates to the same skill inventory.

### 2. `nixfmt/nixfmt`, subject [agents/agency-operator/flake.nix](../../../agents/agency-operator/flake.nix), digest `e3d0ebc57224b6d23997aa2a7f6287f44e70243fb697d07b082ccb666c27a6d4`

- **Consequence:** minor to medium for review safety. The operator's flake wires
  the protector input, the kit layers, and the operator's extra layer modules;
  its drift reflows the `outputs` argument list over 8 lines in a 35-line file.
- **Refactor:** run nixfmt over [agents/agency-operator/flake.nix](../../../agents/agency-operator/flake.nix)
  and accept its layout. Inputs, arguments, and extra layer modules stay as
  they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the operator flake evaluates to
  the same outputs.

### 3. `nixfmt/nixfmt`, subject [agents/agency-guardian/flake.nix](../../../agents/agency-guardian/flake.nix), digest `172b4ff6920bf2697b7d0be6c9044b5235ce18c518909aec594e4d6c405dadc1`

- **Consequence:** minor to medium for review safety. The guardian's flake wires
  the protector input and layer module; its 8 changed lines are the same
  `outputs` argument reflow in a 21-line file.
- **Refactor:** run nixfmt over [agents/agency-guardian/flake.nix](../../../agents/agency-guardian/flake.nix)
  and accept its layout. Inputs, arguments, and extra layer modules stay as
  they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the guardian flake evaluates to
  the same outputs.

### 4. `nixfmt/nixfmt`, subject [agents/agency-planner/default.nix](../../../agents/agency-planner/default.nix), digest `9c8a3bb85b5a6a7f4f50708f104e0dda9be09086da4608af6e570dcf046a1010`

- **Consequence:** minor. The planner's module lists its compose layers on one
  line, and nixfmt splits that list over 6 lines. The layer order and values do
  not change.
- **Refactor:** run nixfmt over [agents/agency-planner/default.nix](../../../agents/agency-planner/default.nix)
  and accept its layout.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the planner module composes the
  same layers.

### 5. `nixfmt/nixfmt`, subject [agents/agency-guardian/default.nix](../../../agents/agency-guardian/default.nix), digest `2e9c130d3f311ddca540474fca08fb27120045254a00bb1ed568582c87f6c422`

- **Consequence:** minor. The guardian's module has the same 6-line split of
  its compose layer list on one line, with the same layer order and values.
- **Refactor:** run nixfmt over [agents/agency-guardian/default.nix](../../../agents/agency-guardian/default.nix)
  and accept its layout.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the guardian module composes the
  same layers.

## Testing Decisions

No new automated tests: a pure reformat has no behavior to assert. The proof is
the project's `protector:check` job on the MR pipeline, plus `flake-checks`
(the Nix checks that materialize the agents and layers) to show evaluation is
unchanged. Where the CI result does not settle it, run the protector wrapper
from `devenv shell` and confirm the five findings are gone, the five expect
entries are deleted, the file still holds 16 entries, and no unexpected
violation appears. Testers should check for regressions on a running MR
pipeline and confirm the diff touches only layout in the five files.

## Out of Scope

- The remaining 16 `nixfmt/nixfmt` expect entries: the nine remaining role
  flakes, two role default modules, [devenv.nix](../../../devenv.nix),
  [agents/role.nix](../../../agents/role.nix), and the three layer modules still
  listed.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix` pins or the generated
  `.protector/flake.nix` and `.protector/flake.lock` inputs.
- Any edit to the five files beyond what nixfmt produces.
- Adding, relaxing, or re-silencing any expect entry.

## Further Notes

The five were picked by measured drift on this tree under nixfmt 1.5.0. All 21
entries share one policy and one consequence class, so the ranking is a
priority order, not a claim that any entry hides a bug.
