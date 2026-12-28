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

**Outcome:** the five `nixfmt/nixfmt` findings for `layers/protector/default.nix`, `agents/agency-documenter/flake.nix`, `agents/agency-indexer/flake.nix`, `agents/agency-scaffolder/flake.nix` and `agents/agency-documenter/default.nix` are gone from `.protector/expect.nix` because those files hold the layout the protector stack's nixfmt produces, and the one remaining entry (the scaffolder's agent module) stays byte-for-byte as it is.
**Spec:** [SPEC.md](../../../specs/guardian-five-of-six-nixfmt-entries-leave-the-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../../.protector/expect.nix) carries six `nixfmt/nixfmt` suppressions on `main`, all minor: nixfmt rewrites layout and preserves the syntax tree, so none hides a behaviour fault. The 2026-12-27 guardian review recorded them as the last formatting backlog after the earlier rounds cleared the other entries. Five of the six sit in the protector layer module that ships the CLI binary and the usage skill (its `skills` entry sits on one line where nixfmt splits it), in three role flakes (documenter, indexer and scaffolder, whose `outputs` arguments and description sit in the pre-nixfmt layout) and in the documenter's module (its compose list sits on one line).

Every edit to one of those files lands mixed with layout churn, so a reviewer reading a role's wiring or the protector layer has to separate the edit from reformatting. Because the entries are suppressed, a formatting check stays blocked from going green on this tree, and each edit grows the drift. Each entry stores the digest of the violation recorded when it was written, so it says nothing about a reformatted file; the clean state is canonical layout with the entry deleted.

## In scope

- The five files hold the layout the nixfmt the protector stack pins produces, and nothing in them differs from `main` except what that formatter changes.
- In the protector layer, the package selection and the skill list keep the same values and order, and the two header comments keep their text.
- In the documenter module, `agent.compose` keeps the same layers in the same order (`persona-documenter` then `quickpage`), and the `../role.nix` import keeps the same role and description.
- In the three role flakes (documenter, indexer, scaffolder), the `nixpkgs` and `kit` inputs, `role`, description strings, and `extraLayerModules` names, imports and order stay the same. The scaffolder flake keeps `description` after `extraLayerModules` where it sits today; nixfmt preserves attribute order, so a canonical diff must too.
- The five `nixfmt/nixfmt` entries for those files are deleted from `.protector/expect.nix` by hand, leaving the one entry for the scaffolder's agent module byte-for-byte unchanged.
- Where an existing test asserts on the raw text of one of these files and the canonical layout moves the text it looks for, that assertion is updated to check the same value against the canonical text. No assertion is weakened or deleted to make it pass, and no file is left unformatted.
- The tree means what it means today: the protector layer still evaluates to the same packages and skill, each role flake to the same outputs, the documenter module to the same compose list, and the existing package checks stay green.

## Out of scope

- The one remaining `nixfmt/nixfmt` expect entry and its file, `agents/agency-scaffolder/default.nix`, left for a later review.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix`, `.protector/expect.nix` entries other than the five deletions, the generated `.protector/flake.nix` or `.protector/flake.lock`; `protector sync` and `protector upgrade` regenerate those and are not run here.
- Any edit to the five files beyond what the pinned formatter produces, any shared template that folds the repeated role-flake shape into one origin, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** The stack's nixfmt comes from the nixpkgs pinned in `.protector/flake.lock` (nixfmt 1.5.0 was the version used to measure the drift in earlier rounds), not a floating `nixpkgs#nixfmt` or another release. A different nixfmt can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. Known nixfmt 1.5.0 moves on this tree: a trailing comma added in multiline `outputs` formals (valid Nix, same parsed meaning), a long `=` binding wrapping after `=`, and a one-line list or attribute set split across lines. Anything outside those layout shapes is not canonical output: stop and report the formatter difference rather than hand-editing a file, changing the formatter or touching the pins. The check is `protector check`, plus reading the diff against those shapes.
- **A system protector older than the stack pin rejects the stack file.** A `protector` binary older than the pinned one fails on `backends.gitlab-ci.dependsOn` in `.protector/stack.nix`; that is a tool version mismatch, not evidence about these files. Run the generated `.protector` wrapper where the stack tools are available. The authoritative run is the MR pipeline's `protector-check` job; the included component's `protector:check` job is disabled in this repo with `when: never` so the local job keeps its exit-code retry.
- **Text-reading tests inspect four of the five files.** `src/layers/quickpage.test.ts` reads `agents/agency-{documenter,indexer,scaffolder}/flake.nix` for `layers/quickpage` and each `default.nix` for `layers.quickpage`. `src/layers/writing.test.ts` reads the scaffolder's `flake.nix` and `default.nix` for `layers/writing` and `layers.writing`. `src/layers/slopkit-feedback.test.ts` reads every Flue role's `default.nix`, including the documenter's, for `../role.nix`. Each asserted token is short and survives the wrapping nixfmt produces. The protector layer module is not read as text by a test; the root flake imports it and the guardian image builds it. The check is `npm test`; fallback is to state the same invariant against the canonical layout, never to weaken the assertion.
- **A parse-tree comparison cannot see comments.** `nix-instantiate --parse` ignores comments, so a formatting pass or a stray hand edit could drop or move one without changing the tree. The protector layer has two header comments and the documenter module has the `# agent.name = agency-documenter` line. The check is the diff: every comment still present with its text unchanged, and only its surrounding layout moved.
- **Hand-deleting expect entries can break the Nix file.** `.protector/expect.nix` is parsed Nix, not a text list; a stray comma or bracket makes the tree fail to load before any finding is checked. The check is parsing the file and `protector check` completing with one entry left.
- **A string body could move.** None of the five files holds a Nix indented string on `main`, so no `''` body can re-indent. Each description string must keep the same bytes. The check is the parsed comparison and reading the diff for changed string content.
- **Reformatting can expose another backend's finding.** The expect list is per policy and subject; these five files are clean under deadnix, statix and shellcheck today. The check is `protector check` reporting no unexpected violation. A reformatted file with its entry still listed, or a deleted entry over an unformatted file, is not a valid state; both land in the same change.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five files.

## Approach

Format the five files with the formatter the protector stack pins and delete exactly their five entries from `.protector/expect.nix` by hand, so the generated protector files are never rewritten. Prove meaning is unchanged from the parsed syntax tree and the evaluated outputs rather than from the diff alone: compare each file's syntax tree on `main` and on the branch, check that every comment and string body kept its text, evaluate the protector layer and the three role flakes and the documenter module, run the package and flake checks, then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding instead of deleting the entry), reformatting the sixth file (out of scope; left for a later review), running a floating nixfmt from an unpinned channel (layout the adapter rejects), and folding the repeated role-flake shape into a shared template (changes inputs and evaluation and is not a layout change).

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector check` runs, then no `nixfmt/nixfmt` finding is reported for the five subjects and no unexpected violation is reported from any backend.
- `.protector/expect.nix` holds exactly one entry, the scaffolder's agent module, byte-for-byte identical to its entry on `main`; the five entries for the other files are absent, no entry is added, edited or re-silenced, and the file parses as Nix.
- The protector layer still exposes the same package and skill list in the same order, and its two header comments are still present with the same text.
- The documenter module still imports `../role.nix` with the same role and description, and composes `persona-documenter` then `quickpage`.
- The documenter, indexer and scaffolder flakes still evaluate to the same outputs: the same `nixpkgs` and `kit` inputs, role, description strings, and `extraLayerModules` names, imports and order, with the scaffolder flake still passing `description` after `extraLayerModules`.
- Each of the five files parses to the same syntax tree as on `main`, allowing only the layout-only trailing comma nixfmt adds in multiline `outputs` formals; every comment and string body keeps its text, and no value, input, argument, layer, skill mapping or import changes.
- Any existing test assertion that inspects one of these files as text still checks the same invariant against the canonical layout; none is weakened or deleted, and no other file changes beyond the five formatted files, `.protector/expect.nix` and those assertions.
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged by this MR.
- The existing types, lint, test and flake checks pass on the reformatted tree.

## Proof

- The MR pipeline's `protector-check` job green, showing the five findings absent, one expect entry remaining and no unexpected violation; where the protector stack shell is available, the same `protector check` run from the generated `.protector` wrapper.
- `.protector/expect.nix` diff: five deleted entries, one left, no other line changed, and a parse of the file.
- `nix-instantiate --parse` output for each of the five files on `main` compared with the branch, identical or differing only by the layout-only trailing comma in `outputs` formals; the diff of each file showing only layout and every comment still present.
- Evaluation of the documenter, indexer and scaffolder role packages and the protector layer through the root flake, unchanged from `main`; the `flake-checks` job green (its `agency-devenv-layers` check builds the documenter, indexer and scaffolder images and evaluates the documenter compose list), plus `agency-guardian-layers` (guardian composes the protector layer and mounts its skill) and `agency-documenter-write-tech` (documenter composes `persona-documenter`) run locally where the job does not cover them.
- `npm test`, `check:types` and `lint` output from the `test-node` job or `devenv shell`.
- The MR diff stat naming only the five formatted files, `.protector/expect.nix` and any assertion update, with no change to `.protector/stack.nix`, `.protector/flake.nix` or `.protector/flake.lock`.

## Open decisions

None.
