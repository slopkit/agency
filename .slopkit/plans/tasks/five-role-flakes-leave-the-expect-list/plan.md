---
title: Five role flakes leave the Nix formatting expect list
status: "status::draft"
kind: task
spec: guardian-five-role-flakes-leave-the-nix-formatting-expect-list
source_mr_iid: 402
split_from_mr_iid: 402
mr_iid: 403
---
# Five role flakes hold canonical nixfmt layout and leave the expect list

**Outcome:** the five `nixfmt/nixfmt` findings on the developer, reviewer, janitor, steward and planner role flakes are gone from `.protector/expect.nix` because those five flakes hold the layout the protector stack's nixfmt produces, and the other six formatting entries stay byte-for-byte as they are.
**Spec:** [SPEC.md](../../../specs/guardian-five-role-flakes-leave-the-nix-formatting-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries 11 `nixfmt/nixfmt` suppressions on `main`, all minor, recorded so the protector check runs green on a tree that is not formatted. Five of them are role flakes that wire layer modules: developer, reviewer, janitor, steward and planner. Each is edited whenever a role gains or drops a layer, and the layer list is the part a reviewer reads, so every such edit lands mixed with layout churn. While the five entries stay listed, a formatting check cannot go green on this tree and each day of edits grows the drift.

Each expect entry stores the digest of the violation recorded when it was written, so it says nothing about a reformatted file. The clean state is the file in canonical layout with its entry deleted; a deleted entry over an unformatted file, or a formatted file with its entry left listed, is not a valid state.

## In scope

- Those five role flakes are in the layout the nixfmt the protector stack pins produces; nothing in them differs from `main` except what that formatter changes. Their `nixpkgs` and `kit` inputs, `role`, description strings, `extraLayerModules` names, imports and order, and the role arguments passed to `role-outputs.nix` are unchanged. The planner flake keeps `description` after `extraLayerModules` where it sits today; nixfmt preserves attribute order, so a canonical diff must too.
- Their five `nixfmt/nixfmt` entries are deleted from `.protector/expect.nix` by hand, leaving exactly the six entries for the other subjects, byte-for-byte unchanged.
- Every agent image still composes the same layers and inputs; the flakes evaluate to the same outputs as on `main`, and the existing package and flake checks stay green.
- Where an existing test inspects one of these flakes as text and the canonical layout changes the wrapping it relies on, that assertion is updated to check the same invariant against the canonical text. No assertion is weakened or deleted to make it pass.

## Out of scope

- The other six `nixfmt/nixfmt` expect entries and reformatting those files: the documenter and scaffolder role flakes and default modules, the indexer flake and the protector layer module.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix` pins or the generated `.protector/flake.nix` and `.protector/flake.lock`; `protector sync` and `protector upgrade` are not run here.
- Any edit to the five flakes beyond what the pinned formatter produces, any shared template to extract the repeated flake shape, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** The stack's nixfmt comes from the nixpkgs pinned in `.protector/flake.lock` (nixfmt 1.5.0 was the version used to measure the drift on the earlier rounds), not a floating `nixpkgs#nixfmt` or another channel's release. A different nixfmt can produce layout the adapter rejects, leaving a finding whose digest no longer matches its deleted entry. Known layout moves nixfmt 1.5.0 makes on this tree from the previous round: a trailing comma added in `outputs` formals, which is valid Nix and leaves the syntax tree unchanged; a long binding wrapping after `=`; `inherit` lists one per line; and `} // (` split across lines. In these five flakes the lines over 90 columns are the janitor's outer description at 111 columns, the steward's `mattpocock-research` binding at 99 and the three `osmani-security` bindings at 91, so a wrap there is expected. Anything outside these layout shapes is not canonical output: stop and report the formatter difference rather than hand-editing a file or touching the pins. The check is `protector-check` plus reading the diff against those shapes.
- **A system protector older than the stack pin rejects the stack file.** A `protector` binary older than the pinned one fails on `backends.gitlab-ci.dependsOn` in `.protector/stack.nix`; that is a tool version mismatch, not evidence about these files. Run the generated protector shell wrapper where the stack tools are available. The authoritative run is the MR pipeline's `protector-check` job, which runs the included component's script; the component's own `protector:check` job is disabled here with `when: never` so the local job keeps its exit-code retry.
- **Hand-deleting expect entries can break the Nix file.** `.protector/expect.nix` is parsed Nix, not a text list. A stray comma or bracket makes the tree fail to load before any finding is checked. The check is parsing the file and `protector-check` completing with six entries left.
- **Text-reading tests could break on wrapping.** Only two package tests read the five role flakes as text: `src/layers/quickpage.test.ts` reads every role's `flake.nix` for the substring `layers/quickpage`, and `src/layers/writing.test.ts` reads the writing roles' `flake.nix`, which include developer, janitor, steward and planner, for `layers/writing`. Both assert short path tokens that survive any wrap nixfmt produces. `src/layers/slopkit-feedback.test.ts` reads `default.nix` modules, which this MR does not touch, and `src/ci/publish-agents.test.ts` reads the root `flake.nix` role table, also untouched. The check is `npm test`; fallback is to state the same invariant against the canonical layout, never to weaken it.
- **Reformatting can expose another backend's finding.** These five flakes are clean under deadnix, statix and shellcheck today, and a layout change should not change that. The check is `protector-check` reporting no unexpected violation, with the five entry deletions and the five reformats landing together.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five flakes.

## Approach

Format the five role flakes with the formatter the protector stack pins, and delete exactly their five entries from `.protector/expect.nix` by hand so the generated protector files are never rewritten. Prove meaning is unchanged from the parsed syntax tree and the evaluated outputs rather than from the diff alone: compare each flake's parsed syntax on `main` and on the branch, evaluate each of the five role packages through the root flake so `role-outputs.nix` resolves its layer modules, run the package and flake checks, then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool, which would rewrite generated files and could re-silence a new finding; reformatting the remaining six subjects, which is a later review's work; and folding the repeated flake shape into a shared template, which changes inputs and evaluation and is not a layout change.

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector-check` runs, then no `nixfmt/nixfmt` finding is reported for the developer, reviewer, janitor, steward or planner role flake, and no unexpected violation is reported.
- `.protector/expect.nix` holds exactly the six entries for the other subjects, each byte-for-byte identical to its entry on `main`; the five role-flake entries are absent, and no entry is added, edited or re-silenced.
- Each of the five role flakes parses to the same syntax tree as on `main`, allowing only the layout-only trailing comma nixfmt adds in `outputs` formals. Each evaluates to the same agent outputs: the same `nixpkgs` and `kit` inputs, `role`, description strings, and `extraLayerModules` names, imports and order, with the planner flake still passing `description` after `extraLayerModules`.
- The built agent images still compose the same layers: the steward composes `brave-search` and `gitlab`, the developer does not, and the reviewer, janitor and planner keep the layer modules they declare on `main`.
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged by this MR, and no other file changes beyond the five formatted flakes, the expect list and any test assertion updated to follow the canonical layout.
- The existing types, lint, test and flake checks pass; every test assertion that inspects one of these flakes as text still checks the same invariant.

## Proof

- The MR pipeline's `protector-check` job green, output showing the five findings absent, six entries remaining and no unexpected violation; where the protector stack shell is available, the same `protector check` run from the generated wrapper.
- `.protector/expect.nix` diff: five deleted entries, six left, no other line changed, and the file parses.
- `nix-instantiate --parse` output for each of the five flakes on `main` compared with the branch, identical or differing only by nixfmt's layout-only trailing comma in `outputs` formals, plus each flake's diff showing only layout.
- Evaluation of each of the five role packages through the root flake, unchanged from `main`, and the `flake-checks` job green: it builds `agency-session-tools`, `agency-steward-layers`, `agency-operator-opencode`, `agency-layer-npm`, `agency-memory-layer` and `agency-devenv-layers`, and `agency-steward-layers` asserts the steward composes `brave-search` and `gitlab` while the developer does not.
- `npm test`, `check:types` and `lint` output from the package checks, and the MR diff stat naming only the five formatted flakes, `.protector/expect.nix` and any text-assertion update.

## Open decisions

None.
