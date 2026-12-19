---
title: GitLab CI shell findings and dead Nix lambdas leave the expect list
status: "status::draft"
kind: task
spec: guardian-gitlab-ci-shell-and-dead-lambdas
source_mr_iid: 336
split_from_mr_iid: 336
mr_iid: 338
---
---
title: GitLab CI shell findings and dead Nix lambdas leave the expect list
status: "status::draft"
kind: task
spec: guardian-gitlab-ci-shell-and-dead-lambdas
source_mr_iid: 336
split_from_mr_iid: 336
---
# GitLab CI shell findings and dead Nix lambdas leave the expect list

**Outcome:** the one `gitlab-ci/shellcheck` finding, the one `gitlab-ci/no_heredocs` finding and the 21 `deadnix/unused-lambda-pattern` findings recorded in `.protector/expect.nix` are fixed in the tree and their expect entries are gone, with no new suppression replacing one.
**Spec:** `.slopkit/specs/guardian-gitlab-ci-shell-and-dead-lambdas/SPEC.md`, user stories 1 to 3 and implementation decisions 1 to 3.

## Problem and evidence

`.protector/expect.nix` carries 51 suppressions recorded when the protector layout landed with `--write-expect`. Three groups hide something real:

- `gitlab-ci/shellcheck` on `.gitlab-ci.yml`: the `deploy_review` job exports `RELAY_PUBLIC_ORIGIN="https://$(bash scripts/relay-preview-name.sh).slopkit.dev"` in one command. SC2155 means a failing name lookup does not stop the job; it keeps going with `https://.slopkit.dev` as the preview origin, so sign-in and the readiness gate point at the wrong host.
- `gitlab-ci/no_heredocs` on `.gitlab-ci.yml`: the `flake-checks` `nix build` command and the `kit:ensure-identities` `KIT_ADMIN_TOKEN` guard are YAML block scripts, where an indentation slip changes the shell without looking like a shell edit. The guard is the only thing stopping that job running without an admin token.
- `deadnix/unused-lambda-pattern`, 21 entries: an unused binding (`self` in an `outputs` lambda, `lib`/`layers`/`pkgs` in a layer module, `description` in the shared role-outputs lambda) claims a dependency the lambda never reads and hides the moment a binding stops being used.

The 28 `nixfmt/nixfmt` entries are formatting only and stay for a later review.

## In scope

- The preview origin is resolved into a shell variable on one command and exported from that variable on the next, so a failed name lookup fails the job where it happens. The successful path produces the same origin string as today, and the existing comment explaining which host the origin must name stays.
- No job script item in `.gitlab-ci.yml` is a YAML block scalar (`|` or `>`). The `flake-checks` build becomes one single-line script item carrying the same `nix build` command and the same six check arguments. The `kit:ensure-identities` admin-token guard becomes one single-line script item that still exits 1 with the same message when the token is empty.
- Every unused lambda binding listed in decision 3 of the spec is removed from its lambda pattern, keeping the `...` catch-all wherever callers pass an attribute set with more attributes; a pattern left with nothing bound keeps `{ ... }`. No exported output, flake input or module option changes.
- Every expect entry for those three groups — the shellcheck entry, the no-heredocs entry and all 21 deadnix entries — is deleted from `.protector/expect.nix`. The 28 formatting entries remain byte-for-byte as they are.

## Out of scope

- The 28 `nixfmt/nixfmt` expect entries.
- Adding a `slopkit/protector/check` CI gate.
- Any change to `.protector/stack.nix`, `.protector/flake.nix` or `.protector/flake.lock`, including bumping a pin or the protector rev.
- Adding, relaxing or re-silencing any expect entry, and regenerating the expect file with `--write-expect`.
- Any change to another job's commands or behaviour.

## Risks and unknowns

- Removing a lambda binding can break evaluation where a caller passes that attribute positionally or a module relies on the argument shape. Proof is evaluation of every touched flake and layer, not only `protector check`.
- A single-line `kit:ensure-identities` guard has nested quoting: the YAML scalar must survive as one shell command and still print the same message and exit 1 on an empty token. Check it with an empty `KIT_ADMIN_TOKEN` and with a set one, not only by reading the line.
- `protector check` compares finding digests against the expect list; after the fixes a stale expect entry should show as an unexpected or unmatched entry rather than a silent pass. Both a clean `protector check` and a `--write-expect --dry-run`-style confirmation that the file would not change are worth checking, without rewriting the file.
- The deadnix list names one line per file; the file may have moved since the spec was written. The check is the protector run against the current tree, not the spec's line numbers.

## Dependencies

None. The protector stack, the expect file and the policy bundles are already on `main`; no code seam is shared with an open work item. The open `nixfmt` entries are independent.

## Approach

Fix the three groups in the same change, because the acceptance is one protector run that reports none of them and one expect list that no longer names them. Do the shell edits first (they are live behaviour), then the dead bindings, then delete exactly the three groups' entries from `.protector/expect.nix` by hand rather than regenerating the file, so the formatting entries are provably untouched. Verify by evaluating the touched flakes and layers, parsing `.gitlab-ci.yml` as YAML to compare the three jobs' command lists against today's, and running `protector check` on the result.

## Acceptance criteria

- On an MR pipeline of the change, `protector check` reports none of the 21 `deadnix/unused-lambda-pattern` findings, neither `gitlab-ci` finding, and no unexpected finding.
- `.protector/expect.nix` contains no `gitlab-ci/shellcheck` entry, no `gitlab-ci/no_heredocs` entry and none of the 21 `deadnix/unused-lambda-pattern` entries; the 28 `nixfmt/nixfmt` entries are unchanged.
- In `deploy_review`, a `scripts/relay-preview-name.sh` that fails stops the job before the export; a successful lookup exports the same `https://<name>.slopkit.dev` origin as before.
- Parsing `.gitlab-ci.yml` as YAML yields no block-scalar script item in any job; the `flake-checks` script list has the same `nix build` command and the same six check arguments as before, and the `kit:ensure-identities` guard is one command that exits 1 with the same message when `KIT_ADMIN_TOKEN` is empty and passes when it is set.
- Every touched flake and layer still evaluates to the same outputs; a single-line scriptcheck run on `.gitlab-ci.yml` reports no findings.
- `npm run check:types`, `npm run lint` and `npm test` pass in `devenv shell`.

## Proof

- The protector run on the MR: the three groups' findings absent, the rest of the expect list still matching, no new finding.
- The YAML parse comparison of the `deploy_review`, `flake-checks` and `kit:ensure-identities` script command lists against `main`, plus the empty-token and set-token run of the guard.
- Evaluation of the touched flake and layer outputs against `main` shows the same results.
- The project's checks in `devenv shell` (`npm run check:types`, `npm run lint`, `npm test`) are green, and an MR pipeline shows no regression in the jobs that use `.gitlab-ci.yml`.

## Open decisions

None.
