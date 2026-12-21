---
title: Five more Nix formatting entries leave the expect list
status: "status::draft"
kind: task
spec: guardian-five-more-nixfmt-entries-leave-the-expect-list
source_mr_iid: 370
split_from_mr_iid: 370
mr_iid: 371
---
# Five drifted Nix files hold canonical nixfmt layout and leave the expect list

**Outcome:** the five `nixfmt/nixfmt` findings on `layers/operator-skills/default.nix`, `agents/agency-operator/flake.nix`, `agents/agency-guardian/flake.nix`, `agents/agency-planner/default.nix` and `agents/agency-guardian/default.nix` are gone from `.protector/expect.nix` because those files hold the layout the protector stack's nixfmt produces, and the other 16 formatting entries stay byte-for-byte as they are.
**Spec:** [SPEC.md](../../../specs/guardian-five-more-nixfmt-entries-leave-the-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries 21 `nixfmt/nixfmt` suppressions left after the 2026-12-20 review cleared the five largest. Five of the remaining ones are the largest drift on this tree under nixfmt 1.5.0: `layers/operator-skills/default.nix` at 10 changed lines, the operator and guardian agent flakes at 8 each, and the planner and guardian agent default modules at 6 each. The other 16 carry smaller drift and stay as they are.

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

- **The formatter must be the one the protector stack pins.** A nixfmt from another release can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. The protector stack's formatter is `nixfmt` from the nixpkgs pinned in `.protector/flake.lock` (nixfmt 1.5.0 was the version used to measure the drift), not a floating `nixpkgs#nixfmt`. Known nixfmt 1.5.0 moves on this tree from the previous round: a trailing comma added in `outputs` formals (valid Nix), `inherit` lists one per line with `;` on its own line, a long `= import ...` wrapping after `=`, and `} // (` becoming `}` newline `// (`. Anything outside such layout shapes is not canonical output: stop and report the version difference rather than editing by hand, changing the formatter or touching the pins. The check is `protector check`, plus reading the diff against those shapes.
- **Existing tests read these five files as text, and their assertions are single-line substrings.** Reformatting can wrap a line an assertion expects intact:
  - `layers/operator-skills/default.nix` is read by `src/layers/operator-skills.test.ts` for `./local` and `write-tech-changelog`; the `flake-checks` target `agency-operator-skills` proves the evaluated skill inventory.
  - The operator, guardian and planner agent flakes and default modules are read by `src/layers/quickpage.test.ts` (every role's `agents/agency-<role>/flake.nix` for `layers/quickpage` and `default.nix` for `layers.quickpage`) and by `src/layers/writing.test.ts` (the writing roles' same pair for `layers/writing` and `layers.writing`).
  - The guardian and planner default modules are read by `src/layers/slopkit-feedback.test.ts` for `../role.nix`.
  Each asserted token is short, so wrapping a longer line should leave it intact; the check is `npm test`. Fallback: state the same value against the canonical layout, never weaken the assertion. The `flake-checks` targets `agency-guardian-layers` and `agency-operator-skills` prove the evaluated compose lists and skills.
- **A string body could move.** None of the five files holds a Nix indented string on `main`, so no `''` body can re-indent; the check is reading the diff for any changed string content and the `flake-checks` evaluation.
- **Reformatting can expose another backend's finding.** The expect list is per policy and subject; these five files are clean under the other protector backends today. The check is `protector check` reporting no unexpected violation. A reformatted file with its entry still listed, or a deleted entry over an unformatted file, is not a valid state — both land in the same change.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five files.

## Approach

Format the five files with the formatter the protector stack pins (`nixfmt` 1.5.0 from the pinned nixpkgs, not a floating package) and delete exactly their five entries from `.protector/expect.nix` by hand, so the generated protector files are never rewritten. Prove meaning is unchanged from the parsed syntax tree and the evaluated outputs rather than from the diff alone: compare each file's parsed syntax tree on `main` and on the branch, evaluate the touched agent flakes and the operator skill layer, and run the package checks; then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding instead of deleting the entry), reformatting the remaining 16 files (out of scope; it would turn a narrow formatting review into a tree-wide one), and running a floating nixfmt from an unpinned channel (layout the adapter rejects).

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector check` runs, then no `nixfmt/nixfmt` finding is reported for `layers/operator-skills/default.nix`, `agents/agency-operator/flake.nix`, `agents/agency-guardian/flake.nix`, `agents/agency-planner/default.nix` or `agents/agency-guardian/default.nix`, and no unexpected violation is reported.
- `.protector/expect.nix` holds exactly the 16 entries for the other files, each byte-for-byte identical to its entry on `main`; the five entries for these subjects are absent, and no entry is added, edited or re-silenced.
- The operator skill layer still evaluates to the same skill inventory, and the operator and guardian flakes and the planner and guardian modules still evaluate to the same outputs and compose the same layers in the same order.
- Given a diff of the five files against `main`, every non-whitespace difference is a layout change nixfmt itself makes (for example the added trailing comma in an `outputs` formal list); no value, input, argument, layer, skill mapping or string body changes.
- Any existing test assertion that inspects one of these files as text still checks the same invariant against the canonical layout; none is weakened or deleted, and no other file changes beyond the five formatted files, the expect list and those assertions.

## Proof

- `protector check` run in the protector stack environment where the CI result does not settle it, showing the five findings absent and no unexpected violation, plus the MR pipeline's `protector:check` job green.
- A diff of `.protector/expect.nix` showing five deletions only, and a count of 16 entries.
- A parsed-syntax comparison (`nix-instantiate --parse`) of each of the five files on `main` and on the branch, equal apart from the layout-only trailing comma nixfmt adds in `outputs` formals, plus the diff showing layout only and the `flake-checks` job green (the agents and the skill inventory evaluate unchanged).
- `check:types`, `lint` and `npm test` output on the branch from `devenv shell`.
- The MR diff stat naming only the five formatted files, `.protector/expect.nix` and any text assertion updated to follow the canonical layout; `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` unchanged.

## Open decisions

None.
