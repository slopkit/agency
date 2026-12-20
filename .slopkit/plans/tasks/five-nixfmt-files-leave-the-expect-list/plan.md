---
title: Five Nix formatting entries leave the expect list
status: "status::draft"
kind: task
spec: guardian-five-nixfmt-entries-leave-the-expect-list
source_mr_iid: 358
split_from_mr_iid: 358
mr_iid: 359
---
# Five drifted Nix files are formatted and leave the expect list

**Outcome:** the five `nixfmt/nixfmt` findings on `flake.nix`, `deploy.nix`, `layers/agency/default.nix`, `layers/operator-kit/default.nix` and `agents/role-outputs.nix` are gone from `.protector/expect.nix` because those files hold the layout the protector stack's nixfmt produces, and the other 21 formatting entries stay byte-for-byte as they are.
**Spec:** [SPEC.md](../../../specs/guardian-five-nixfmt-entries-leave-the-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries 26 `nixfmt/nixfmt` suppressions, all minor, recorded so the protector check runs green on a tree that is not formatted. Five of them are the largest drift in the tree: the root flake still uses the older leading-comma layout and rewrites about 1179 lines under nixfmt 1.5.0, while `deploy.nix`, `layers/agency/default.nix`, `layers/operator-kit/default.nix` and `agents/role-outputs.nix` drift 32 to 46 lines. The other 21 files drift 3 to 10 lines.

The cost is on review and on the check itself. Every edit to one of those five files lands mixed with layout churn, so a reviewer reading the role table or the deployment manifest has to separate the edit from reformatting. And because the five entries are suppressed, a formatting check cannot go green on this tree; each edit grows the drift. Each entry stores the digest of the violation recorded when it was written, so it says nothing about a reformatted file — the only clean state is the file in canonical layout with the entry deleted.

## In scope

- Those five files are in the layout the nixfmt the protector stack pins produces, and nothing in them differs from the tree except what that formatter changes.
- The five `nixfmt/nixfmt` entries for those files are deleted from `.protector/expect.nix` by hand; exactly the 21 entries for the other files remain, byte-for-byte unchanged.
- Where an existing test asserts on the raw text of one of these files and the canonical layout changes the wrapping it relies on, that assertion is updated to check the same invariant against the canonical text (for example, a whitespace-tolerant pattern). No assertion is weakened or deleted to make it pass, and no file is left unformatted.
- The tree means what it means today: every agent output, layer module, deployment configuration and check is the same as before the reformat, and the existing package checks stay green.

## Out of scope

- The other 21 `nixfmt/nixfmt` expect entries and reformatting any of those files.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix`, the generated `.protector/flake.nix` or `.protector/flake.lock`; `protector sync` and `protector upgrade` regenerate those and are not run here.
- Any edit to the five files beyond what the pinned formatter produces, and any new, edited or re-silenced expect entry.

## Risks and unknowns

- **The formatter must be the one the protector stack pins.** A nixfmt from another channel or release can produce layout the adapter rejects, leaving a finding whose digest no longer matches the deleted entry. Format with the formatter the protector stack provides (the generated `.protector/flake.nix` shell pins nixfmt; nixfmt 1.5.0 was the version used to measure the drift), then run `protector check`. If a finding remains or a new one appears after formatting, stop and report the version or flag difference rather than editing the file by hand, changing the formatter choice or touching the pins.
- **Existing tests read all five files as text.** Reformatting can wrap a line an assertion expects on one line, even though the value is unchanged:
  - `flake.nix`: `src/ci/publish-agents.test.ts` builds its role list from the `roles` table with `/^\s+([a-z]+) = "Agency [a-z]+: /gm`, which breaks if a long role description wraps after `=`; it and `src/layers/slopkit-feedback.test.ts`, `src/layers/quickpage.test.ts`, `src/layers/devenv.test.ts` also expect single-line `toContain` strings in the file.
  - `agents/role-outputs.nix` and `deploy.nix`: `src/layers/slopkit-feedback.test.ts` expects specific single-line imports and the `KIT_FEEDBACK_PROJECTS = feedbackProjects` / `MOB_API_KEY = mobKey` lines.
  - `layers/agency/default.nix`: `src/layers/agency-layer.test.ts` reads the file text for secret names, packages and a `secret = true` pattern.
  - `layers/operator-kit/default.nix`: `src/tools/opencode/adapters.test.ts` parses `files.".opencode/kit/<path>".source = ` with a regex that assumes `.source = ` stays on one line, and `src/tools/no-flue.test.ts` checks those entry paths as substrings; the layer's adapter sources are read from `src/tools/opencode/*.ts` at evaluation time, so the only layer-local text at risk is the `installPhase` indented string and these attribute lines.
  The check is `npm test`. Fallback: update the assertion to state the same invariant against the canonical layout, never weaken it to fit.
- **An indented string could be re-indented.** The operator layer's `installPhase` script is a Nix indented string; its evaluated value must stay identical even if the formatter moves its indentation. The check is evaluating the layer (`flake-checks`) and reading the diff for any changed string body.
- **Reformatting can expose another backend's finding.** The expect list is per policy and subject; the five files are clean under the other protector backends today, and a layout change should not change that. The check is `protector check` reporting no unexpected violation. A reformatted file with its entry still listed, or a deleted entry over an unformatted file, is not a valid state — both land in the same change.

## Dependencies

None. The protector stack and expect list are on `main`, and no open work item touches these five files.

## Approach

Format the five files with the formatter the protector stack pins and delete exactly their five entries from `.protector/expect.nix` by hand, so the generated protector files are never rewritten. Prove meaning is unchanged before touching the expect list: compare each file's parsed syntax tree on `main` and on the branch, evaluate the touched flakes and layers, and run the package checks; then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

Rejected: regenerating the expect list with a protector tool (it would rewrite generated files and could re-silence a new finding instead of deleting the entry), and reformatting the remaining 21 files (out of scope; it would turn a narrow formatting review into a tree-wide one).

## Acceptance criteria

- Given the reformatted tree and the edited `.protector/expect.nix`, when `protector check` runs, then no `nixfmt/nixfmt` finding is reported for `flake.nix`, `deploy.nix`, `layers/agency/default.nix`, `layers/operator-kit/default.nix` or `agents/role-outputs.nix`, and no unexpected violation is reported.
- `.protector/expect.nix` holds exactly the 21 entries for the other files, each byte-for-byte identical to its entry on `main`; the five entries for these subjects are absent, and no entry is added, edited or re-silenced.
- Each of the five files parses to the same syntax tree as on `main`, and each evaluated output — every role flake's packages, the agency and operator layers' modules, the deployment configuration `deploy.nix` emits, and the root flake's checks — is the same as on `main`. No binding, output, argument, value or string content changes; where an indented string's indentation moved, its evaluated value is unchanged.
- `.protector/stack.nix`, `.protector/flake.nix` and `.protector/flake.lock` are unchanged by this MR, and no other file changes beyond the five formatted files, the expect list and any test assertion updated to follow the canonical layout.
- The existing types, lint, test and flake checks pass; every test assertion that inspects one of these files as text still checks the same invariant.

## Proof

- `protector check` run in the protector stack shell, and the `protector:check` job on the MR pipeline, showing the five findings gone and no unexpected violations.
- `.protector/expect.nix` diff: five deleted entries, 21 left, no other line changed.
- `nix-instantiate --parse` output for each of the five files on `main` compared with the branch, identical; the diff of each file showing only layout, and the evaluated value shown for any indented string the formatter re-indented.
- `flake-checks` job output (agents, layers and deploy materialize and evaluate) and `npm test`, `check:types`, `lint` output from the package checks.
- The MR diff stat naming only the five formatted files, `.protector/expect.nix` and any text-assertion update.

## Open decisions

None.
