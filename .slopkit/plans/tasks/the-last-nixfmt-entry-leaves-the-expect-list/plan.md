---
title: The last Nix formatting entry leaves the expect list
status: "status::draft"
kind: task
spec: guardian-last-nixfmt-entry-leaves-the-expect-list
source_mr_iid: 455
split_from_mr_iid: 455
mr_iid: 456
---
# The scaffolder module holds canonical nixfmt layout and the expect list is empty

**Outcome:** `agents/agency-scaffolder/default.nix` holds the layout the protector stack's nixfmt produces, its single `nixfmt/nixfmt` entry is deleted from `.protector/expect.nix`, and the violations list is empty, so the protector check runs on a tree with no formatting suppressions and the scaffolder composes the same layers as today.
**Spec:** [SPEC.md](../../../specs/guardian-last-nixfmt-entry-leaves-the-expect-list/SPEC.md), user stories 1 and 2 and the implementation decisions.

## Problem and evidence

On `main` `40f96b0`, `.protector/expect.nix` holds one entry, of policy `nixfmt/nixfmt`, on subject `agents/agency-scaffolder/default.nix` with digest `4ed50b17f31d67bcfc48054982077c7eb77768dad55a57a662cc2a87fab455ab`. The module's `agent.compose = [ layers.writing layers.quickpage ];` sits on one line, while nixfmt puts each layer on its own line and every other role module in `agents/` already uses that layout.

The remaining entry suppresses one formatting finding, so the protector check cannot go green on a clean tree, and any edit to the module carries a layout reflow beside the real edit. Each expect entry holds the digest recorded when it was written, so it says nothing about a reformatted file: the clean state is the file in canonical layout with the entry deleted.

## In scope

- The scaffolder module is in the layout the nixfmt the protector stack pins produces; nothing in it differs from `main` except what that formatter changes. The role, description string, imported role module and both compose layers keep the same values and order (`layers.writing`, then `layers.quickpage`).
- Its one `nixfmt/nixfmt` entry is deleted from `.protector/expect.nix` by hand, leaving an empty `violations` list.
- The scaffolder module still evaluates to the same compose layers, and the existing package and flake checks stay green.

## Out of scope

- Any change to `.protector/stack.nix` pins or the generated `.protector/flake.nix` and `.protector/flake.lock`; `protector sync` and `protector upgrade` are not run here.
- Adding a formatting CI gate or a pre-commit format hook.
- Any edit to the scaffolder module beyond what the pinned formatter produces, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** The stack's nixfmt comes from the nixpkgs pinned in `.protector/flake.lock` (nixfmt 1.5.0, the version the spec names). A nixfmt from another channel or release can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. The expected shape in this file is narrow: the two-element `agent.compose` list expands to one layer per line. Anything beyond that shape is not canonical output: stop and report the formatter difference rather than hand-editing the file or touching the pins. The check is `protector-check` plus reading the diff against that shape.
- **A system protector older than the stack pin rejects the stack file.** Run the protector check through the generated protector shell wrapper, where the stack tools are available; the authoritative run is the MR pipeline's `protector-check` job (the component's `protector:check` job is disabled on this project). Fallback for a local run is `devenv`, per the spec.
- **An empty expect list must still parse.** `.protector/expect.nix` is parsed Nix: deleting the entry leaves `{ violations = [ ]; }` (or the formatter-equivalent empty list), and a stray bracket breaks loading before any finding is checked. The check is parsing the file and `protector-check` completing with zero entries.
- **A text-reading test could break on wrapping.** No package test reads `agents/agency-scaffolder/default.nix` as text today; `src/ci/publish-agents.test.ts` reads the root `flake.nix` role table and `src/layers/*.test.ts` read role flakes and layer modules, none touched here. The check is `npm test`; if one does read it, state the same invariant against the canonical layout, never weaken it.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches the scaffolder module.

## Approach

Format `agents/agency-scaffolder/default.nix` with the formatter the protector stack pins and delete the entry from `.protector/expect.nix` by hand so the generated protector files are never rewritten. Prove meaning is unchanged by comparing the parsed syntax tree on `main` and on the branch and evaluating the scaffolder module's compose layers, then run `protector-check` to confirm the finding is gone and no unexpected violation replaced it.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding instead of leaving the list empty), and hand-editing the module to the expected layout instead of formatting it (a hand layout can drift from the formatter and leave a fresh finding).

## Acceptance criteria

- Given the reformatted module and the edited `.protector/expect.nix`, when `protector-check` runs, then no `nixfmt/nixfmt` finding is reported for `agents/agency-scaffolder/default.nix` and no unexpected violation is reported.
- `.protector/expect.nix` has an empty `violations` list: the scaffolder entry is absent, and no entry is added, edited or re-silenced.
- `agents/agency-scaffolder/default.nix` parses to the same syntax tree as on `main` (allowing only layout) and evaluates to the same role, description, imported role module and compose layers in the same order (`layers.writing`, then `layers.quickpage`).
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged by this MR, and the diff touches only the scaffolder module and the one deleted expect entry.
- The existing types, lint, test and flake checks pass.

## Proof

- `protector-check` job on the MR pipeline output, plus a local protector run through the generated wrapper or `devenv` where CI does not settle it, showing the finding gone, the expect list empty and no unexpected violation.
- `.protector/expect.nix` diff: one deleted entry, empty list, no other line changed.
- `nix-instantiate --parse` output for `agents/agency-scaffolder/default.nix` on `main` compared with the branch, identical; the file diff showing only the compose list expanded to one layer per line, and the evaluated compose layers listed.
- `flake-checks` job output (agents and layers materialize and evaluate) and `npm run check:types`, `lint` and `test` output from the package checks.
- The MR diff stat naming only the two files.

## Open decisions

None.
