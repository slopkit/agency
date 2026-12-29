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

**Outcome:** `agents/agency-scaffolder/default.nix` holds the layout the protector stack's nixfmt produces, its single `nixfmt/nixfmt` entry is deleted from `.protector/expect.nix`, and the violations list is empty, so the protector runs on a tree with no formatting suppressions and the scaffolder composes the same layers as today.
**Spec:** [SPEC.md](../../../specs/guardian-last-nixfmt-entry-leaves-the-expect-list/SPEC.md), user stories 1 and 2 and the implementation decisions.

## Problem and evidence

On `main` at `9f430a8f`, `.protector/expect.nix` holds one entry, of policy `nixfmt/nixfmt`, on subject `agents/agency-scaffolder/default.nix` with digest `4ed50b17f31d67bcfc48054982077c7eb77768dad55a57a662cc2a87fab455ab`. It is the last one left after the earlier cleanups, most recently `959ae032`, which formatted five sibling files and deliberately left this entry because the module's drift was the one remaining.

`agents/agency-scaffolder/default.nix` writes `agent.compose = [ layers.writing layers.quickpage ];` on one line. `agents/agency-indexer/default.nix` composes the same two layers in the layout nixfmt produces: one layer per line. The entry suppresses that single formatting finding, so the protector check cannot go green on a clean tree, and the next edit to the module would land mixed with a layout reflow. Each entry stores the digest recorded when it was written, so the clean state is the formatted file with the entry deleted, not a rewritten digest.

## In scope

- The scaffolder module is in the layout the nixfmt the protector stack pins produces, and nothing in it differs from `main` except what that formatter changes. The role, description, imported role module and both compose layers keep the same values and order (`layers.writing`, then `layers.quickpage`).
- Its one `nixfmt/nixfmt` entry is deleted from `.protector/expect.nix` by hand, leaving an empty `violations` list.
- The scaffolder module still evaluates to the same compose layers, and the existing package and flake checks stay green.

## Out of scope

- Any change to `.protector/stack.nix` pins or the generated `.protector/flake.nix` and `.protector/flake.lock`; `protector sync` and `protector upgrade` are not run here.
- Adding a formatting CI gate or a pre-commit format hook.
- Any edit to the scaffolder module beyond what the pinned formatter produces, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** The stack supplies nixfmt through the pinned adapter and nixpkgs in `.protector/flake.lock` (nixfmt 1.5.0, the version the spec names), not a floating `nixpkgs#nixfmt`. A different release can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. The expected shape here is narrow: the compose list expands to one layer per line, the same shape `agents/agency-indexer/default.nix` already holds. Anything beyond that shape is not canonical output: stop and report the formatter difference rather than hand-editing the file or touching the pins. The check is the MR's `protector-check` job plus reading the diff against that shape.
- **The protector must run with the stack's tools.** The `protector` command resolves through the generated stack shell, which supplies the pinned adapter, while this project disables the component's `protector:check` job and runs its script as `protector-check`. The MR pipeline job is the authoritative proof; run `protector check --dir . --gate ci` from the stack shell (or `devenv`) only when that job is missing or failed.
- **An empty expect list must still parse.** `.protector/expect.nix` is parsed Nix: deleting the entry line leaves an empty `violations` list in the existing `violations = [ ... ];` block, and a stray bracket breaks loading before any finding is compared. The check is `nix-instantiate --parse .protector/expect.nix` and a protector run that completes with zero entries.
- **Three layer tests read every Flue role's `default.nix` as text, the scaffolder module among them.** `src/layers/writing.test.ts` expects `layers.writing`, `src/layers/quickpage.test.ts` expects `layers.quickpage`, and `src/layers/slopkit-feedback.test.ts` expects `../role.nix`. Each asserted value is a single token that survives the line wrap, so the check is `npm test`; if one does break, state the same value against the canonical layout, never weaken or delete the assertion. No test reads the module for its compose-list layout.
- **This is the last entry, so the expected set becomes empty.** Any other finding the protector sees today would already be reported as unexpected, but an empty list leaves no room for a digest to absorb a mistake: a reformatted file with its entry still listed, or a deleted entry over an unformatted file, both fail. The check is `protector-check` reporting zero findings for the whole tree.

## Dependencies

None. The protector stack, the spec from !455 and the expect list are on `main`, and no open work item touches the scaffolder module.

## Approach

Format `agents/agency-scaffolder/default.nix` with the formatter the protector stack pins and delete the entry from `.protector/expect.nix` by hand in the same change, so the generated protector files are never rewritten. Prove meaning is unchanged by comparing the parsed syntax tree on `main` and on the branch and evaluating the scaffolder module's compose layers, then confirm the protector reports no finding and no unexpected violation replaced the deleted one.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding instead of leaving the list empty), and hand-editing the module to the expected layout instead of formatting it (a hand layout can drift from the formatter and leave a fresh finding).

## Acceptance criteria

- Given the reformatted module and the deleted expect entry, when the protector runs on the branch, it reports no violation for any file in the tree: the scaffolder formatting finding is gone and no unexpected violation appears.
- `.protector/expect.nix` holds an empty `violations` list: the scaffolder entry is absent, and no entry is added, edited or re-silenced.
- `agents/agency-scaffolder/default.nix` parses to the same syntax tree as on `main` (layout only), and evaluates to the same role, description, imported role module and compose layers in the same order (`layers.writing`, then `layers.quickpage`).
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged from `main`, and the diff touches only the scaffolder module and the one deleted expect entry, apart from a text assertion that had to follow the canonical layout.
- The existing types, lint, test and flake checks pass.

## Proof

- The MR pipeline's `protector-check` job output showing zero violations; where that job is missing or failed, the same result from `protector check --dir . --gate ci` in the generated stack shell, plus `nix-instantiate --parse .protector/expect.nix` succeeding.
- `.protector/expect.nix` diff: one deleted entry, empty list, no other line changed.
- `nix-instantiate --parse agents/agency-scaffolder/default.nix` on `main` compared with the branch, identical; the file diff showing only the compose list expanded to one layer per line, and the evaluated compose layers listed.
- The `flake-checks` job output (agents and layers materialize and evaluate) and `npm run check:types`, `lint` and `test` output from the package checks, including the writing, quickpage and slopkit-feedback layer tests that read the scaffolder module.
- The MR diff stat naming only the two files.

## Open decisions

None.
