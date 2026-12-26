---
title: Five role flakes leave the Nix formatting expect list
status: "status::draft"
kind: task
spec: guardian-five-role-flakes-leave-the-nix-formatting-expect-list
source_mr_iid: 402
split_from_mr_iid: 402
mr_iid: 403
---
# Five role flakes are reformatted and leave the expect list

**Outcome:** the five `nixfmt/nixfmt` findings on the developer, reviewer, janitor, steward and planner role flakes are gone from `.protector/expect.nix` because those five flakes hold the layout the protector stack's nixfmt produces, and the other six formatting entries stay byte-for-byte as they are.
**Spec:** [SPEC.md](../../../specs/guardian-five-role-flakes-leave-the-nix-formatting-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries 11 `nixfmt/nixfmt` suppressions on `main`, all minor, recorded so the protector check runs green on a tree that is not formatted. Five of them are role flakes that wire several layer modules each: developer, reviewer, janitor, steward and planner. Each is edited whenever a role gains or drops a layer, and the layer list is the part a reviewer reads, so every such edit lands mixed with layout churn. While the five entries stay listed, a formatting check cannot go green on this tree and each day of edits grows the drift.

## In scope

- Those five role flakes are in the layout the nixfmt the protector stack pins produces; nothing in them differs from `main` except what that formatter changes. Their inputs, role description, layer module lists and argument order are unchanged.
- Their five `nixfmt/nixfmt` entries are deleted from `.protector/expect.nix` by hand, leaving exactly the six entries for the other subjects, byte-for-byte unchanged.
- Every agent image still composes the same layers and inputs; the flakes evaluate to the same outputs as on `main` and the existing package and flake checks stay green.
- Where an existing test inspects one of these flakes as text and the canonical layout changes the wrapping it relies on, that assertion is updated to check the same invariant against the canonical text. No assertion is weakened or deleted to make it pass.

## Out of scope

- The other six `nixfmt/nixfmt` expect entries and reformatting any of those files.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix` pins or the generated `.protector/flake.nix` and `.protector/flake.lock`; `protector sync` and `protector upgrade` are not run here.
- Any edit to the five flakes beyond what the pinned formatter produces, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** A nixfmt from another channel or release can produce layout the adapter rejects, leaving a finding whose digest no longer matches its deleted entry. Format with the formatter the protector stack provides, then run `protector check`. If a finding remains or a new one appears, stop and report the version or flag difference rather than hand-editing the file or touching the pins.
- **A deleted entry over an unformatted file, or a formatted file with its entry left listed, is not a valid state.** Both land in the same change; the check is `protector check` reporting neither the five findings nor an unexpected violation.
- **A test may read a role flake as text.** The package test suite covers the role flakes mainly through the publish loop's directory scan, which is layout-tolerant, but an assertion expecting a single line could break if the formatter wraps it. The check is `npm test`; fallback is to state the same invariant against the canonical layout, never to weaken it.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five flakes.

## Approach

Format the five role flakes with the formatter the protector stack pins, and delete exactly their five entries from `.protector/expect.nix` by hand so the generated protector files are never rewritten. Prove meaning is unchanged before touching the expect list: compare each flake's parsed syntax tree on `main` and on the branch, evaluate the touched flakes, and run the package checks; then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool, which would rewrite generated files and could re-silence a new finding; reformatting the remaining six entries, which is a later review's work.

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector check` runs, then no `nixfmt/nixfmt` finding is reported for the developer, reviewer, janitor, steward or planner role flake, and no unexpected violation is reported.
- `.protector/expect.nix` holds exactly the six entries for the other subjects, each byte-for-byte identical to its entry on `main`; the five role-flake entries are absent, and no entry is added, edited or re-silenced.
- Each of the five role flakes parses to the same syntax tree as on `main`, and each evaluates to the same agent outputs: the same inputs, role description, layer module list and argument order. Where an indented string's indentation moved, its evaluated value is unchanged.
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged by this MR, and no other file changes beyond the five formatted flakes, the expect list and any test assertion updated to follow the canonical layout.
- The existing types, lint, test and flake checks pass; every test assertion that inspects one of these flakes as text still checks the same invariant.

## Proof

- `protector check` run in the protector stack shell, and the `protector:check` job on the MR pipeline, showing the five findings gone and no unexpected violations.
- `.protector/expect.nix` diff: five deleted entries, six left, no other line changed.
- `nix-instantiate --parse` output for each of the five flakes on `main` compared with the branch, identical, and each flake's diff showing only layout.
- `flake-checks` job output (agents and layers materialize and evaluate) and `npm test`, `check:types`, `lint` output from the package checks.
- The MR diff stat naming only the five formatted flakes, `.protector/expect.nix` and any text-assertion update.

## Open decisions

None.
