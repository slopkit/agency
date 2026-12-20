---
title: Five Nix formatting entries leave the expect list
status: "status::draft"
kind: task
source_mr_iid: 358
split_from_mr_iid: 358
mr_iid: 359
---
---
title: Five Nix formatting entries leave the expect list
status: "status::draft"
kind: task
spec: guardian-five-nixfmt-entries-leave-the-expect-list
source_mr_iid: 358
split_from_mr_iid: 358
---

# Five drifted Nix files are formatted and leave the expect list

**Outcome:** the five `nixfmt/nixfmt` findings on `flake.nix`, `deploy.nix`, `layers/agency/default.nix`, `layers/operator-kit/default.nix` and `agents/role-outputs.nix` are gone from `.protector/expect.nix` because those files are formatted with the nixfmt the protector stack pins, and the remaining 21 formatting entries stay untouched.
**Spec:** [SPEC.md](../../../specs/guardian-five-nixfmt-entries-leave-the-expect-list/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 5.

## Problem and evidence

`.protector/expect.nix` carries 26 `nixfmt/nixfmt` suppressions. The five named in the spec are the largest drift in the tree: the root flake still uses the older leading-comma layout and rewrites about 1179 lines under nixfmt 1.5.0, while `deploy.nix`, `layers/agency/default.nix`, `layers/operator-kit/default.nix` and `agents/role-outputs.nix` drift 32 to 46 lines. Each edit in those files mixes real changes with layout churn, and the suppression keeps a formatting check from ever going green.

## In scope

- Those five files hold the layout the nixfmt pinned by the protector stack produces, and nothing differs in them except what that formatter changes.
- The five `nixfmt/nixfmt` entries for those files are deleted from `.protector/expect.nix` by hand; the file then holds the 21 entries for the other files exactly as they are.
- The tree still evaluates as today: every agent output, layer module, deployment configuration and check is the same as before the reformat, and the existing test suite stays green where it reads these files as text.

## Out of scope

- The other 21 `nixfmt/nixfmt` expect entries and reformatting any of those files.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix`, the generated `.protector/flake.nix` or `.protector/flake.lock`.
- Any edit to the five files beyond what the pinned formatter produces, and any new or re-silenced expect entry.

## Risks and unknowns

- **The local nixfmt version may differ from the pinned one.** A different formatter release can leave a violation whose digest still matches the old entry or produce layout the check rejects. The check is running the formatter the protector stack pins (from `devenv shell`, or the backend's own binary) and then `protector check`; if the digests do not clear, stop and report the version mismatch rather than editing the formatter choice.
- **Tests inspect some of these files as text.** `src/ci/publish-agents.test.ts` and `src/layers/slopkit-feedback.test.ts` assert on strings and a line regex inside `flake.nix` and `agents/role-outputs.nix`. Formatting can in principle wrap a line the regex expects to hold. The check is `npm test`; the fallback is fixing the test's expectation to match the canonical layout, not unformatting the file.
- **`layers/operator-kit/default.nix` embeds generated tool-source strings.** The reformat must leave each string's bytes unchanged; the check is comparing string contents before and after, and the layer's evaluation.
- **Expect digests cover file content.** Reformatting one file whose violation is also suppressed under another policy would surface that other violation. All five subjects appear only in the remaining nixfmt entries; the check is `protector check` showing no unexpected violation.

## Dependencies

None. The protector stack and expect file are on `main`, and no open work item touches these five files.

## Approach

Format the five files with the pinned nixfmt and delete exactly their five expect entries by hand, leaving the other 21 untouched. Prove meaning is unchanged by evaluating the touched flakes and layers (the `flake-checks` checks and the root flake's outputs) and running the existing test suite, then run `protector check` to confirm the five findings are gone and no unexpected violation appeared.

## Acceptance criteria

- Given the reformatted tree, when `protector check` runs against `.protector/expect.nix`, then no `nixfmt/nixfmt` finding is reported for `flake.nix`, `deploy.nix`, `layers/agency/default.nix`, `layers/operator-kit/default.nix` or `agents/role-outputs.nix`, and no unexpected violation is reported.
- The five expect entries for those subjects are absent from `.protector/expect.nix`, and exactly the 21 entries for the other files remain, byte-for-byte unchanged.
- Each of the five files differs from `main` only in what the pinned nixfmt produces; no binding, output, argument, value or string content changes.
- Every role flake, the agency layer, the operator layer and the deployment manifest evaluate to the same packages, modules and configuration as on `main`, and the existing types, lint and test checks pass.

## Proof

- `protector check` output from the reformatted tree showing the five findings gone and no unexpected violations.
- `.protector/expect.nix` diff showing only the five deleted entries, with 21 left.
- `nix flake check` / the `flake-checks` checks and the existing test suite (`npm test`, `check:types`, `lint`) passing.
- A diff of each of the five files confirming only layout changed.

## Open decisions

None.
