---
title: Five Nix formatting entries leave the expect list
kind: spec
mr_iid: 358
---
# Five Nix formatting entries leave the expect list

Guardian review, 2026-12-20, on main `9d75bda`. The protector layout is current
(`.protector/stack.nix`, `.protector/expect.nix`, and the generated flake are in
place, with no legacy root files), so today's work is the backlog.

The previous review (!336) removed the shellcheck, block-script and dead-lambda
entries. `.protector/expect.nix` now holds 26 entries, all `nixfmt/nixfmt`. All
26 are minor: nixfmt rewrites layout and preserves the syntax tree, so no entry
hides a behavior fault. This spec takes the five whose drift is largest and
whose files are most costly to review, and leaves the other 21 for a later
review.

## Problem Statement

Every Nix edit in a drifted file mixes two layouts in one diff. The root flake
is the worst: a local nixfmt 1.5.0 run rewrites 1179 lines because the file
still uses the older leading-comma layout, while the rest of the tree is near
canonical. A reviewer reading a change to the role list, layer wiring, or checks
cannot separate the edit from the layout churn. Four more central files carry
smaller drift in the same way: the deployment manifest that wires relay env and
secrets, the agency layer that declares secrets and network rules, the operator
layer that builds the operator's tools, and the shared role outputs every agent
flake imports. Their reformat deltas under the same tool are 32 to 46 lines,
while the tree's other 21 nixfmt files change 3 to 10 lines.

Because the five entries are suppressed, a formatting check stays blocked from
going green on this tree; each day of edits grows the drift.

## Solution

Those five files are reformatted with the nixfmt the protector stack pins, and
their five `.protector/expect.nix` entries are deleted. No new suppression
replaces an old one, and the other 21 entries stay exactly as they are.
Reformatting preserves each file's meaning, so agents, layers, deployment, and
checks behave as they do today.

## User Stories

1. As a reviewer of a change to the root flake, I want the file in one canonical
   style, so the diff shows only the edits someone made.
2. As a maintainer reading a change to deployment or layer wiring, I want the
   layout noise gone from those files, so I can check the token, secret, and
   network lines without scanning past reformatting.
3. As the next guardian, I want each review to clear the largest formatting
   entries, so the backlog reaches zero without one giant reformat merge.

## Implementation Decisions

All five entries share the policy `nixfmt/nixfmt`. Their guessed consequence is
minor: review noise and a blocked format check, not a behavior fault. Ranked by
drift size and how costly the file is to review:

### 1. `nixfmt/nixfmt`, subject [flake.nix](../../../flake.nix), digest `60c80c6b780d60b4ffd6036c70567a51d73fdff6ce7c17e2d0fc19db07ba2cd0`

- **Consequence:** highest of the remaining entries. It is the largest drift in
  the tree (1179 changed lines locally, because of the old leading-comma layout)
  and the file defines every agent output, layer module, check, and publish
  target, so it is edited often and read carefully.
- **Refactor:** run nixfmt over [flake.nix](../../../flake.nix) and accept its
  layout. No binding, output, or argument changes.
- **Acceptance:** the `nixfmt/nixfmt` finding for `flake.nix` is no longer
  reported by `protector check`, its expect entry is deleted, no unexpected
  violation replaces it, and the flake evaluates to the same outputs.

### 2. `nixfmt/nixfmt`, subject [deploy.nix](../../../deploy.nix), digest `6302983b7fd070329b4be8f6f638fda04dc13389a3a01b68b2a8d1c0184ab49f`

- **Consequence:** medium for review safety. This is the production deployment
  manifest, where relay env forwarding, the in-cluster Postgres DSN, and secret
  wiring live. Reformat noise there sits on the lines a reviewer most needs to
  read closely.
- **Refactor:** run nixfmt over [deploy.nix](../../../deploy.nix), including the
  conditionals and the `//` concatenations around env sets. Values and
  precedence stay as they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for `deploy.nix` is no longer
  reported, its expect entry is deleted, and the emitted deployment
  configuration is unchanged.

### 3. `nixfmt/nixfmt`, subject [layers/agency/default.nix](../../../layers/agency/default.nix), digest `79c90b07d56fbfafef497cde7e20437dbdbca4fb22529ddf2ff5800aa7be11b9`

- **Consequence:** medium for review safety. The agency layer declares secret
  inputs, network allow rules, the webhook route, and the model service; a
  formatting diff over those declarations slows the review that matters most.
- **Refactor:** run nixfmt over [layers/agency/default.nix](../../../layers/agency/default.nix)
  and accept its layout, including argument sets, dependency lists, and model
  entries.
- **Acceptance:** the `nixfmt/nixfmt` finding for `layers/agency/default.nix` is
  no longer reported, its expect entry is deleted, and the layer still
  evaluates to the same module.

### 4. `nixfmt/nixfmt`, subject [layers/operator-kit/default.nix](../../../layers/operator-kit/default.nix), digest `1f86a71f58047215b5eb79dd43e1bb8628dbe94e7b0188eb89916099a677e802`

- **Consequence:** minor to medium. The operator layer carries the tool plugins
  whose sources mirror the shared core modules, and its larger drift (46 lines)
  makes edits there noisier than average.
- **Refactor:** run nixfmt over [layers/operator-kit/default.nix](../../../layers/operator-kit/default.nix).
  The generated tool-source strings keep their exact content.
- **Acceptance:** the `nixfmt/nixfmt` finding for `layers/operator-kit/default.nix`
  is no longer reported, its expect entry is deleted, and the layer's tool
  sources and module output are unchanged.

### 5. `nixfmt/nixfmt`, subject [agents/role-outputs.nix](../../../agents/role-outputs.nix), digest `458dc87815304a11b945b339769cea3cc4988b61a335cb1dd87e35aac2d0a157`

- **Consequence:** minor to medium. Every agent flake imports this shared output
  module; its drift is 34 lines in a 44-line file, the largest share of any
  entry.
- **Refactor:** run nixfmt over [agents/role-outputs.nix](../../../agents/role-outputs.nix)
  and accept its layout.
- **Acceptance:** the `nixfmt/nixfmt` finding for `agents/role-outputs.nix` is
  no longer reported, its expect entry is deleted, and every role flake
  evaluates to the same packages.

## Testing Decisions

No new automated tests: a pure reformat has no behavior to assert. The proof is
the project's `protector:check` job on the MR pipeline, plus `flake-checks`
(the Nix checks that materialize the agents and layers) to show evaluation is
unchanged. Where the CI result does not settle it, run the protector wrapper
from `devenv shell` and confirm the five findings are gone, the five expect
entries are deleted, the file still holds 21 entries, and no unexpected
violation appears. Testers should check for regressions on a running MR
pipeline and confirm the diff touches only layout in the five files.

## Out of Scope

- The remaining 21 `nixfmt/nixfmt` expect entries: the other 11 role flakes,
  four role default modules, [agents/role.nix](../../../agents/role.nix), the
  four layer modules still listed, and [devenv.nix](../../../devenv.nix).
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix` pins or the generated
  `.protector/flake.nix` and `.protector/flake.lock` inputs.
- Any edit to the five files beyond what nixfmt produces.
- Adding, relaxing, or re-silencing any expect entry.

## Further Notes

The five were picked by measured drift on this tree (nixfmt 1.5.0, the
formatter's current release) with the two files that carry secret and network
wiring ordered ahead of larger groups where drift is routine. All 26 entries
share one policy and one consequence class, so the ranking is a priority order,
not a claim that any entry hides a bug.
