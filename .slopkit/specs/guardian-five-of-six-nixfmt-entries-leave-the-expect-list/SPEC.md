---
mr_iid: 413
---
# Five of the six remaining Nix formatting entries leave the expect list

Guardian review, 2026-12-27, on main `abd459e`. The protector layout is current
(`.protector/stack.nix`, `.protector/expect.nix`, and the generated flake are in
place, with no legacy root files and the stack pins matching the generated
flake), so today's work is the backlog.

The 2026-12-26 review (!402, fixed in the following task MR) removed five role
flakes. `.protector/expect.nix` now holds six entries, all `nixfmt/nixfmt`. All
are minor: nixfmt rewrites layout and preserves the syntax tree, so no entry
hides a behavior fault. This spec takes five of the six and leaves the
scaffolder's agent module for a later review.

## Problem Statement

Every Nix edit in a drifted file mixes two layouts in one diff. On this tree the
remaining drift is small, in four role files and the protector layer module that
ships the CLI binary and the protector skill. A reviewer checking a change to an
agent's wiring or to the protector layer still sees the old layout reflowed
beside the real edit.

Because the entries are suppressed, a formatting check stays blocked from going
green on this tree; each day of edits grows the drift.

## Solution

Five of the six files are reformatted with the nixfmt the protector stack pins,
and their five `.protector/expect.nix` entries are deleted. No new suppression
replaces an old one, and the one remaining entry stays exactly as it is.
Reformatting preserves each file's meaning, so agents, layers, and checks
behave as they do today.

## User Stories

1. As a reviewer of a change to an agent's flake or module, I want those files
   in one canonical style, so the diff shows only the edits someone made.
2. As a maintainer reading the protector layer, I want its package and skill
   declaration in one canonical style, so the diff stays readable.
3. As the next guardian, I want this review to leave only one formatting entry,
   so a later review can clear the backlog to zero.

## Implementation Decisions

All five entries share the policy `nixfmt/nixfmt`. Their guessed consequence is
minor: review noise and a blocked format check, not a behavior fault. Ranked by
how much wiring each file carries:

### 1. `nixfmt/nixfmt`, subject [layers/protector/default.nix](../../../layers/protector/default.nix), digest `b84ed2da56ff613ef0a37467e5086eb2089890cf1b84099a97b1d3751c1e0087`

- **Consequence:** minor to medium for review safety. The layer ships the
  protector binary and its usage skill for the guardian, and today its skill
  entry sits on one line where nixfmt splits it. The layer's packages and
  skills do not change.
- **Refactor:** run nixfmt over [layers/protector/default.nix](../../../layers/protector/default.nix)
  and accept its layout. The skill entry and package selection keep the same
  values and order.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported by `protector check`, its expect entry is deleted, no unexpected
  violation replaces it, and the layer evaluates to the same skill and package
  list.

### 2. `nixfmt/nixfmt`, subject [agents/agency-documenter/flake.nix](../../../agents/agency-documenter/flake.nix), digest `84ab8de1d5b39b5a457f16a6290eee49d8431b5a34de1971c509c8179b367028`

- **Consequence:** minor for review safety. The documenter's flake wires the
  kit input and its extra layer modules, and today its `outputs` arguments and
  description sit in the pre-nixfmt layout. Inputs, arguments, and modules do
  not change.
- **Refactor:** run nixfmt over [agents/agency-documenter/flake.nix](../../../agents/agency-documenter/flake.nix)
  and accept its layout.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the documenter flake evaluates to
  the same outputs.

### 3. `nixfmt/nixfmt`, subject [agents/agency-indexer/flake.nix](../../../agents/agency-indexer/flake.nix), digest `c8a40d92eef298ce6049ab94314c2cbf11ee278cfd2f65e6e4d3133176320935`

- **Consequence:** minor. The indexer's flake wires the kit input and its extra
  layer modules with the same pre-nixfmt layout as the documenter's. Inputs,
  arguments, and modules do not change.
- **Refactor:** run nixfmt over [agents/agency-indexer/flake.nix](../../../agents/agency-indexer/flake.nix)
  and accept its layout.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the indexer flake evaluates to the
  same outputs.

### 4. `nixfmt/nixfmt`, subject [agents/agency-scaffolder/flake.nix](../../../agents/agency-scaffolder/flake.nix), digest `2244137cfce15d708cb08d17db37fb66ee61adee81c64d4adba2e0a2bcc32d36`

- **Consequence:** minor. The scaffolder's flake wires the kit input and its
  extra layer modules with the same pre-nixfmt layout. Inputs, arguments, and
  modules do not change.
- **Refactor:** run nixfmt over [agents/agency-scaffolder/flake.nix](../../../agents/agency-scaffolder/flake.nix)
  and accept its layout.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the scaffolder flake evaluates to
  the same outputs.

### 5. `nixfmt/nixfmt`, subject [agents/agency-documenter/default.nix](../../../agents/agency-documenter/default.nix), digest `0119bddaaa57abbe176e8ab71dae793f41e5ab6f5904bae26afca96f7c23e8f6`

- **Consequence:** minor. The documenter's module lists its compose layers on
  one line, and nixfmt splits that list across lines. The layer order and
  values do not change.
- **Refactor:** run nixfmt over [agents/agency-documenter/default.nix](../../../agents/agency-documenter/default.nix)
  and accept its layout.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the documenter module composes the
  same layers.

## Testing Decisions

No new automated tests: a pure reformat has no behavior to assert. The proof is
the project's `protector:check` job on the MR pipeline, plus `flake-checks`
(the Nix checks that materialize the agents and layers) to show evaluation is
unchanged. Where the CI result does not settle it, run the protector wrapper
from `devenv shell` and confirm the five findings are gone, the five expect
entries are deleted, the file still holds one entry, and no unexpected
violation appears. Testers should check for regressions on a running MR
pipeline and confirm the diff touches only layout in the five files.

## Out of Scope

- The one remaining `nixfmt/nixfmt` entry for
  [agents/agency-scaffolder/default.nix](../../../agents/agency-scaffolder/default.nix),
  left for a later review.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix` pins or the generated
  `.protector/flake.nix` and `.protector/flake.lock` inputs.
- Any edit to the five files beyond what nixfmt produces.
- Adding, relaxing, or re-silencing any expect entry.

## Further Notes

All six entries share one policy and one consequence class, so the ranking is a
priority order, not a claim that any entry hides a bug.
