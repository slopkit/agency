---
title: The last Nix formatting entry leaves the expect list
kind: spec
mr_iid: 455
---
# The last Nix formatting entry leaves the expect list

Guardian review, 2026-12-29, on main `40f96b0`. The protector layout is current:
the legacy root files are gone, `.protector/stack.nix` and `.protector/expect.nix`
are in place, and the generated `.protector/flake.nix` pins the same revs as the
stack, so today's work is the backlog.

The 2026-12-26 review (!402) cleared the last role flakes. `.protector/expect.nix`
now holds a single entry, of policy `nixfmt/nixfmt`:

- subject: `agents/agency-scaffolder/default.nix`
- digest: `4ed50b17f31d67bcfc48054982077c7eb77768dad55a57a662cc2a87fab455ab`

## Problem Statement

The scaffolder's module lists its two compose layers on one line, while nixfmt —
the formatter the protector stack pins — puts each layer on its own line. Every
other role module in `agents/` already uses that layout. The remaining entry
suppresses one formatting finding, so the protector check cannot go green on a
clean tree and any edit to this file carries a layout reflow beside the real
edit.

## Solution

The scaffolder's module is reformatted with the pinned nixfmt and its
`.protector/expect.nix` entry is deleted. No suppression replaces it, and the
expect list becomes empty. Reformatting preserves the module's meaning, so the
scaffolder role composes the same layers and behaves as it does today.

## User Stories

1. As the next guardian, I want the expect list empty, so the protector check
   runs without a suppression backlog.
2. As a reviewer of a change to the scaffolder role, I want its layer list in
   the same layout as every other role, so the diff shows only real edits.

## Implementation Decisions

One `nixfmt/nixfmt` entry, guessed consequence minor: layout and review noise,
not a behavior fault. It has no security-relevant sibling.

- **Expect entry:** `nixfmt/nixfmt`, subject `agents/agency-scaffolder/default.nix`,
  digest `4ed50b17f31d67bcfc48054982077c7eb77768dad55a57a662cc2a87fab455ab`.
- **Refactor:** format [agents/agency-scaffolder/default.nix](../../../agents/agency-scaffolder/default.nix)
  with the pinned nixfmt (1.5.0) and accept its layout — the compose list
  expands to one layer per line. The role, description, imported role module and
  both compose layers keep the same values and order.
- **Acceptance:** `protector check` no longer reports the finding; the entry is
  deleted from [`.protector/expect.nix`](../../../.protector/expect.nix), leaving
  an empty violations list; no new unexpected violation appears; and the
  scaffolder module evaluates to the same compose layers.

## Testing Decisions

No new automated tests: a pure reformat has no behavior to assert. The proof is
the project's `protector:check` job on the MR pipeline, plus `flake-checks` (the
Nix checks that materialize the agents and layers) to show evaluation is
unchanged. Where CI does not settle it, run the protector wrapper from `devenv`
and confirm the finding is gone, the expect list is empty, and no unexpected
violation appears. Testers should confirm the diff touches only layout in the
one file and the one deleted expect entry.

## Out of Scope

- Any change to `.protector/stack.nix` pins or the generated `.protector/flake.nix`
  and `.protector/flake.lock` inputs.
- Adding a formatting CI gate or a pre-commit format hook.
- Any edit to the scaffolder module beyond what nixfmt produces.
- Adding or re-silencing any expect entry.

## Further Notes

The reformat matches the layout the other role modules already use, including
the guardian, planner and reviewer modules formatted in earlier guardian specs.
