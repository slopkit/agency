---
title: Four role Nix files and the protector layer leave the expect list
status: "status::draft"
kind: task
spec: guardian-five-of-six-nixfmt-entries-leave-the-expect-list
source_mr_iid: 413
split_from_mr_iid: 413
mr_iid: 414
---
# Four role Nix files and the protector layer hold canonical nixfmt layout

**Outcome:** the five `nixfmt/nixfmt` findings for `layers/protector/default.nix`, `agents/agency-documenter/flake.nix`, `agents/agency-documenter/default.nix`, `agents/agency-indexer/flake.nix` and `agents/agency-scaffolder/flake.nix` are gone from `.protector/expect.nix` because those files hold the layout the protector stack's nixfmt produces, and the one remaining entry (the scaffolder's agent module) stays byte-for-byte as it is.
**Spec:** [SPEC.md](../../../specs/guardian-five-of-six-nixfmt-entries-leave-the-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries six `nixfmt/nixfmt` suppressions, all minor: nixfmt rewrites layout and preserves the syntax tree, so none hides a behaviour fault. Five of them sit in the protector layer module that ships the CLI binary and the protector skill, in three role flakes (documenter, indexer, scaffolder) and in the documenter's module.

Every edit to one of those files lands mixed with layout churn, so a reviewer reading a role's wiring or the protector layer has to separate the edit from reformatting. Because the entries are suppressed, a formatting check stays blocked from going green on this tree, and each edit grows the drift. Each entry stores the digest of the violation recorded when it was written, so it says nothing about a reformatted file; the clean state is canonical layout with the entry deleted.

## In scope

- The five files hold the layout the nixfmt the protector stack pins produces, and nothing in them differs from the tree except what that formatter changes.
- The five `nixfmt/nixfmt` entries for those files are deleted from `.protector/expect.nix`; the one remaining entry for the scaffolder's agent module stays byte-for-byte unchanged.
- Where an existing test asserts on the raw text of one of these files and the canonical layout moves the text it looks for, that assertion is updated to check the same value against the canonical text. No assertion is weakened or deleted to make it pass, and no file is left unformatted.
- The tree means what it means today: the protector layer still evaluates to the same packages and skills, each role flake to the same outputs, the documenter module to the same compose list, and the existing package checks stay green.

## Out of scope

- The one remaining `nixfmt/nixfmt` expect entry and its file, left for a later review.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix`, `.protector/expect.nix` entries other than the five deletions, the generated `.protector/flake.nix` or `.protector/flake.lock`; `protector sync` and `protector upgrade` regenerate those and are not run here.
- Any edit to the five files beyond what the pinned formatter produces, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** A nixfmt from another release can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. Format with the formatter the protector stack provides (the nixpkgs pinned in `.protector/flake.lock`; nixfmt 1.5.0 measured the drift), not a floating `nixpkgs#nixfmt`. If a finding remains or a new one appears after formatting, stop and report the version or flag difference rather than editing the file by hand, changing the formatter or touching the pins. The check is `protector check`.
- **Reformatting a short declaration can move text a check reads.** The five files are not read as text by the current tests, but the `flake-checks` targets that materialize agents and layers are the real guard: the produced packages and skill lists must be identical. The check is `npm test` and `flake-checks`; a failure on an indented string or wrapping is fixed by comparing evaluated outputs, never by hand-editing the formatted layout.
- **Reformatting can expose another backend's finding.** The expect list is per policy and subject; these five files are clean under the other protector backends today. The check is `protector check` reporting no unexpected violation. A reformatted file with its entry still listed, or a deleted entry over an unformatted file, is not a valid state — both land in the same change.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five files.

## Approach

Format the five files with the formatter the protector stack pins and delete exactly their five entries from `.protector/expect.nix` by hand, so the generated protector files are never rewritten. Prove meaning is unchanged from parsed syntax trees and evaluated outputs rather than from the diff alone: compare each file's syntax tree on `main` and on the branch, evaluate the protector layer and the three role flakes and the documenter module, and run the package checks; then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding instead of deleting the entry), reformatting the sixth file (out of scope; left for a later review), and running a floating nixfmt from an unpinned channel (layout the adapter rejects).

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector check` runs, then no `nixfmt/nixfmt` finding is reported for the five subjects and no unexpected violation is reported.
- `.protector/expect.nix` holds exactly one entry — the scaffolder's agent module — byte-for-byte identical to its entry on `main`; the five entries for the other files are absent, and no entry is added, edited or re-silenced.
- The protector layer still evaluates to the same package and skill list, the documenter, indexer and scaffolder flakes still evaluate to the same outputs, and the documenter module composes the same layers in the same order.
- Each of the five files parses to the same syntax tree as on `main`, and the diff of each file shows only layout.
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged by this MR, and no other file changes beyond the five formatted files, the expect list and any test assertion updated to follow the canonical layout.
- The existing types, lint, test and flake checks pass.

## Proof

- `protector check` run in the protector stack shell, and the `protector:check` job on the MR pipeline, showing the five findings gone and no unexpected violations.
- `.protector/expect.nix` diff: five deleted entries, one left, no other line changed.
- `nix-instantiate --parse` output for each of the five files on `main` compared with the branch, identical; the diff of each file showing only layout.
- `flake-checks` job output (the protector layer and the three role flakes and modules materialize and evaluate) and `npm test`, `check:types`, `lint` output from the package checks.
- The MR diff stat naming only the five formatted files, `.protector/expect.nix` and any assertion update.

## Open decisions

None.
