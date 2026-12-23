---
title: Five wiring-focused Nix files are formatted and leave the expect list
status: "status::draft"
kind: task
spec: guardian-five-wiring-nixfmt-entries-leave-the-expect-list
source_mr_iid: 382
split_from_mr_iid: 382
mr_iid: 384
---
# Five wiring-focused Nix files are formatted and leave the expect list

**Outcome:** the five `nixfmt/nixfmt` findings on `layers/devenv/default.nix`, `agents/role.nix`, `layers/fetched-skills/default.nix`, `devenv.nix` and `agents/agency-tester/flake.nix` are gone from `.protector/expect.nix` because those files hold the layout the protector stack's nixfmt produces, and the other 11 formatting entries stay byte-for-byte as they are.
**Spec:** [SPEC.md](../../../specs/guardian-five-wiring-nixfmt-entries-leave-the-expect-list/SPEC.md), user stories 1 to 4 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries 16 `nixfmt/nixfmt` suppressions, all minor. Five of them sit on files whose surrounding lines reviewers read closely: the devenv layer's sandbox allow list and writable paths, the shared role module every role composes, the fetched-skills layer's pinned revisions and SRI hashes, the root dev shell's credential-bearing `rig` download, and the tester's role flake.

Because those entries are suppressed, a formatting check cannot go green on this tree; each edit to one of those files lands mixed with layout churn, so a reviewer must separate the change from reformatting. Each entry stores the digest of the violation recorded when it was written, so it says nothing about a reformatted file — the only clean state is the file in canonical layout with the entry deleted.

## In scope

- Those five files are in the layout the nixfmt the protector stack pins produces, with every host, path, package, revision, hash, comment, embedded script text and attribute value unchanged.
- The five `nixfmt/nixfmt` entries for those subjects are deleted from `.protector/expect.nix` by hand; exactly the 11 entries for the other files remain, byte-for-byte unchanged.
- Where an existing test asserts on the raw text of one of these files and the canonical layout changes the wrapping it relies on, that assertion is updated to check the same invariant against the canonical text. No assertion is weakened or deleted to make it pass, and no file is left unformatted.
- The tree means what it means today: every agent configuration, layer module, check and the dev shell's packages, scripts and environment are the same as before the reformat, and the existing package checks stay green.

## Out of scope

- The other 11 `nixfmt/nixfmt` expect entries and reformatting any of those files.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix`, the generated `.protector/flake.nix` or `.protector/flake.lock`; no layout migration or sync regeneration.
- Any edit to the five files beyond what the pinned formatter produces, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** A nixfmt from another channel or release can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. Format with the formatter the generated `.protector/flake.nix` shell provides and run `protector check`. If a finding remains or a new one appears, stop and report the version or flag difference rather than hand-editing the file or touching the pins.
- **Existing tests read these files as text.** `src/layers/devenv.test.ts` reads `layers/devenv/default.nix`, and `src/layers/slopkit-feedback.test.ts` expects specific single-line content in `agents/role.nix`; `src/layers/quickpage.test.ts` reads `agents/agency-<role>/flake.nix`. Reformatting can wrap a line such a `toContain` expects on one line even though the value is unchanged. The check is `npm test`; fallback is to restate the same invariant tolerantly, never to weaken it.
- **An indented string could be re-indented.** The dev shell script and the tester flake's embedded text are Nix indented strings; their evaluated value must stay identical even if the formatter moves indentation. The check is evaluating the touched flakes and layers and reading the diff for any changed string body.
- **Reformatting can expose another backend's finding.** A layout change should not create one, since the five files are clean under the other protector backends today. The check is `protector check` reporting no unexpected violation. A reformatted file with its entry still listed, or a deleted entry over an unformatted file, is not a valid state.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five files.

## Approach

Format the five files with the formatter the protector stack pins and delete exactly their five entries from `.protector/expect.nix` by hand, so the generated protector files are never rewritten. Prove meaning is unchanged first: compare each file's parsed syntax tree on `main` and on the branch, evaluate the touched flakes and layers, and run the package checks; then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding), and reformatting the remaining 11 files (out of scope; it would turn a narrow formatting review into a tree-wide one).

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector check` runs, then no `nixfmt/nixfmt` finding is reported for `layers/devenv/default.nix`, `agents/role.nix`, `layers/fetched-skills/default.nix`, `devenv.nix` or `agents/agency-tester/flake.nix`, and no unexpected violation is reported.
- `.protector/expect.nix` holds exactly the 11 entries for the other files, each byte-for-byte identical to its entry on `main`; the five entries for these subjects are absent, and no entry is added, edited or re-silenced.
- Each of the five files parses to the same syntax tree as on `main`, and every evaluated output — the devenv, fetched-skills and agency layers' modules, each role module built through `agents/role.nix`, the tester flake's outputs, and the dev shell's packages, scripts and environment — is the same as on `main`. Where an indented string's indentation moved, its evaluated value is unchanged.
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged by this MR, and no other file changes beyond the five formatted files, the expect list and any test assertion updated to follow the canonical layout.
- The existing types, lint, test and flake checks pass; every test assertion that inspects one of these files as text still checks the same invariant.

## Proof

- `protector check` run in the protector stack shell, and the `protector:check` job on the MR pipeline, showing the five findings gone and no unexpected violations.
- `.protector/expect.nix` diff: five deleted entries, 11 left, no other line changed.
- `nix-instantiate --parse` output for each of the five files on `main` compared with the branch, identical; the diff of each file showing only layout, and the evaluated value shown for any indented string the formatter re-indented.
- `flake-checks` job output (agents, layers and dev shell materialize and evaluate) and `npm test`, `check:types`, `lint` output from the package checks.
- The MR diff stat naming only the five formatted files, `.protector/expect.nix` and any text-assertion update.

## Open decisions

None.
