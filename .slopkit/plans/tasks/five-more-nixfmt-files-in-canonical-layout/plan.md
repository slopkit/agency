---
title: Five more Nix formatting entries leave the expect list
status: "status::draft"
kind: task
spec: guardian-five-more-nixfmt-entries-leave-the-expect-list
source_mr_iid: 370
split_from_mr_iid: 370
mr_iid: 371
---
---
title: Five more Nix formatting entries leave the expect list
status: "status::draft"
kind: task
spec: guardian-five-more-nixfmt-entries-leave-the-expect-list
source_mr_iid: 370
split_from_mr_iid: 370
---
# Five drifted Nix files hold canonical nixfmt layout and leave the expect list

**Outcome:** the five `nixfmt/nixfmt` findings on `layers/operator-skills/default.nix`, `agents/agency-operator/flake.nix`, `agents/agency-guardian/flake.nix`, `agents/agency-planner/default.nix` and `agents/agency-guardian/default.nix` are gone from `.protector/expect.nix` because those files hold the layout the protector stack's nixfmt produces, and the other 16 formatting entries stay byte-for-byte as they are.
**Spec:** [SPEC.md](../../../specs/guardian-five-more-nixfmt-entries-leave-the-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries 21 `nixfmt/nixfmt` suppressions left after the 2026-12-20 review cleared the five largest. Five of the remaining ones are the largest drift on this tree under nixfmt 1.5.0: `layers/operator-skills/default.nix` at 10 changed lines, the operator and guardian agent flakes at 8 each, and the planner and guardian agent default modules at 6 each. The other 16 drift 3 to 10 lines and stay as they are.

Every edit to one of those files lands mixed with layout churn, so a reviewer reading the operator's skill inventory or a role's compose list has to separate the edit from reformatting. And because the entries are suppressed, a formatting check stays blocked from going green on this tree; each edit grows the drift. Each entry stores the digest of the violation recorded when it was written, so it says nothing about a reformatted file — the clean state is the file in canonical layout with its entry deleted.

## In scope

- Those five files hold the layout the nixfmt the protector stack pins produces, and nothing in them differs from the tree except what that formatter changes.
- The five `nixfmt/nixfmt` entries for those files are deleted from `.protector/expect.nix`; exactly the 16 entries for the other files remain, byte-for-byte unchanged.
- Where an existing test asserts on the raw text of one of these files and the canonical layout moves the text it looks for, that assertion is updated to check the same value against the canonical text. No assertion is weakened or deleted to make it pass, and no file is left unformatted.
- The tree means what it means today: every role flake, agent module and layer evaluates to the same outputs, compose list and skill inventory as before the reformat, and the existing package checks stay green.

## Out of scope

- The other 16 `nixfmt/nixfmt` expect entries and reformatting any of those files.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix`, `.protector/expect.nix` entries other than the five deletions, the generated `.protector/flake.nix` or `.protector/flake.lock`; `protector sync` and `protector upgrade` regenerate those and are not run here.
- Any edit to the five files beyond what the pinned formatter produces, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** A nixfmt from another channel or release can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. Format with the formatter the generated `.protector/flake.nix` pins (nixfmt 1.5.0 was the version used to measure the drift), then run `protector check`. If a finding remains or a new one appears after formatting, stop and report the version difference rather than editing files by hand, changing the formatter choice or touching the pins.
- **An existing test reads one of the files as text.** `src/layers/operator-skills.test.ts` reads `layers/operator-skills/default.nix` and expects `.toContain("./local")` and `.toContain("write-tech-changelog")` — single-string assertions that survive wrapping, but a reformat could still split either literal if it were long enough to wrap. The check is `npm test`. Fallback: state the same value against the canonical layout, never weaken the assertion. The other four files have no test reading their text on `main`.
- **An indented string could be re-indented.** If any of the five files holds a Nix indented string, its evaluated value must stay identical even if the formatter moves the indentation. The check is `flake-checks` and reading the diff for any changed string body. The known layout facts from the previous round apply here too: `outputs` formals gain a trailing comma (valid Nix), indented-string bodies shift uniformly with their closing `''`, `inherit` lists go one per line with `;` on its own line, and `} // (` becomes `}` newline `// (`.
- **Reformatting can expose another backend's finding.** The expect list is per policy and subject; these five files are clean under the other protector backends today. The check is `protector check` reporting no unexpected violation. A reformatted file with its entry still listed, or a deleted entry over an unformatted file, is not a valid state — both land in the same change.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five files.

## Approach

Format the five files with the formatter the protector stack pins and delete exactly their five entries from `.protector/expect.nix` by hand, so the generated protector files are never rewritten. Prove meaning is unchanged before touching the expect list: compare each file's parsed syntax tree on `main` and on the branch, evaluate the touched agent flakes and layer, and run the package checks; then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding instead of deleting the entry), and reformatting the remaining 16 files (out of scope; it would turn a narrow formatting review into a tree-wide one).

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector check` runs, then no `nixfmt/nixfmt` finding is reported for `layers/operator-skills/default.nix`, `agents/agency-operator/flake.nix`, `agents/agency-guardian/flake.nix`, `agents/agency-planner/default.nix` or `agents/agency-guardian/default.nix`, and no unexpected violation is reported.
- `.protector/expect.nix` holds exactly the 16 entries for the other files, each byte-for-byte identical to its entry on `main`; the five entries for these subjects are absent, and no entry is added, edited or re-silenced.
- The operator skill layer still evaluates to the same skill inventory, and the operator and guardian flakes and the planner and guardian modules still evaluate to the same outputs and compose the same layers in the same order.
- Given a diff of the five files against `main`, every non-whitespace difference is a layout change nixfmt itself makes (for example the added trailing comma in an `outputs` formal list); no value, input, argument, layer or skill mapping changes.
- Given the branch, the package checks (`check:types`, `lint`, `npm test`) and the project's `flake-checks` pass.

## Proof

- `protector check` output showing the five findings absent and no new violation, run from the project's dev shell where CI does not settle it.
- A diff of `.protector/expect.nix` showing five deletions only, and a count of 16 entries.
- A syntax-tree comparison of each of the five files on `main` and on the branch (AST equal apart from the trailing comma nixfmt adds in `outputs` formals), plus the `flake-checks` job result showing the agents and layer evaluate unchanged.
- The `check:types`, `lint` and `npm test` output on the branch, and the MR pipeline's `protector:check` and `flake-checks` jobs green.

## Open decisions

None.
