---
title: GitLab CI shell findings and dead Nix lambdas leave the expect list
status: "status::draft"
kind: task
spec: guardian-gitlab-ci-shell-and-dead-lambdas
source_mr_iid: 336
split_from_mr_iid: 336
mr_iid: 338
---
# GitLab CI shell findings and dead Nix lambdas leave the expect list

**Outcome:** the one `gitlab-ci/shellcheck` finding, the one `gitlab-ci/no_heredocs` finding and the 21 `deadnix/unused-lambda-pattern` findings recorded in `.protector/expect.nix` are fixed in the tree and their expect entries are gone, with no new suppression replacing one.
**Spec:** [SPEC.md](../../../specs/guardian-gitlab-ci-shell-and-dead-lambdas/SPEC.md), user stories 1 to 3 and implementation decisions 1 to 3.

## Problem and evidence

[`.protector/expect.nix`](../../../.protector/expect.nix) carries 51 suppressions recorded when the protector layout landed with `--write-expect`: 21 `deadnix/unused-lambda-pattern`, 28 `nixfmt/nixfmt`, one `gitlab-ci/no_heredocs` and one `gitlab-ci/shellcheck`. Three of those groups hide something real:

- `gitlab-ci/shellcheck` on [`.gitlab-ci.yml`](../../../.gitlab-ci.yml) line 486: the `deploy_review` job exports `RELAY_PUBLIC_ORIGIN="https://$(bash scripts/relay-preview-name.sh).slopkit.dev"` in one command. SC2155 means a failing name lookup does not stop the job; it keeps going with `https://.slopkit.dev` as the preview origin, so sign-in and the readiness gate point at the wrong host.
- `gitlab-ci/no_heredocs` on `.gitlab-ci.yml` lines 183 to 190 and 802 to 806: the `flake-checks` `nix build` command and the `kit:ensure-identities` `KIT_ADMIN_TOKEN` guard are YAML block scripts, where an indentation slip changes the shell without looking like a shell edit. The guard is the only thing stopping that job running without an admin token.
- `deadnix/unused-lambda-pattern`, 21 entries across role and layer flakes: unused bindings such as `self` in an `outputs` lambda, `lib`/`layers`/`pkgs` in a layer module, and `description` in the shared role-outputs lambda claim a dependency the lambda never reads and hide the moment a binding stops being used.

The 28 `nixfmt/nixfmt` entries are formatting only and stay for a later review.

## In scope

- The preview origin is resolved into a shell variable on one command and exported from that variable on the next, so a failed name lookup fails the job where it happens. The successful path produces the same origin string as today, and the existing comment explaining which host the origin must name stays.
- No job script item in `.gitlab-ci.yml` is a YAML block scalar (`|` or `>`). The `flake-checks` build becomes one single-line script item carrying the same `nix build` command and the same six check arguments. The `kit:ensure-identities` admin-token guard becomes one single-line script item that still exits 1 with the same message when the token is empty.
- Every unused lambda binding listed in decision 3 of the spec is removed from its lambda pattern, keeping the `...` catch-all wherever callers pass an attribute set with more attributes; a pattern left with nothing bound keeps `{ ... }`. No exported output, flake input or module option changes, and every caller still evaluates.
- Every expect entry for those three groups — the shellcheck entry, the no-heredocs entry and all 21 deadnix entries — is deleted from `.protector/expect.nix`. The 28 formatting entries remain byte-for-byte as they are.

## Out of scope

- The 28 `nixfmt/nixfmt` expect entries, and reformatting any file to clear a formatting finding.
- Adding a `slopkit/protector/check` CI gate.
- Any change to `.protector/stack.nix`, `.protector/flake.nix` or `.protector/flake.lock`, including bumping a pin or the protector rev.
- Adding, relaxing or re-silencing any expect entry, and regenerating the expect file with `--write-expect`.
- Any change to another job's commands or behaviour.

## Risks and unknowns

- **The shared role-outputs lambda has no catch-all, and every role flake passes it a `description`.** Removing the unused `description` binding without either a catch-all or dropping the argument at the callers makes every role flake fail with an unexpected argument at evaluation. The check is evaluating every role flake's outputs (the root flake's role packages exercise all of them). Either resolution is fine as long as no exported output changes.
- **Some of the 21 files also carry a `nixfmt/nixfmt` expect entry.** If the nixfmt violation digest covers file content, editing one of them changes its digest and `protector check` reports an unexpected nixfmt violation even though formatting is untouched. The check is writing the current violations to a temp expect path (`--write-expect /tmp/...`, leaving the committed file alone) and diffing against `.protector/expect.nix` after the edits. If a formatting digest moved, stop and report it rather than editing a formatting entry (out of scope).
- **The single-line guard has nested quoting.** The YAML scalar must survive as one shell command and still print the same message and exit 1 on an empty token. Check it with an empty `KIT_ADMIN_TOKEN` and with a set one, not only by reading the line.
- **`protector check` is not a CI job in this repo.** The `slopkit/protector/check` gate is out of scope, so proof is a local run of the `protector` wrapper exposed by `devenv shell` (the same command the guardian runs), not an MR pipeline job.
- **`protector check` compares finding digests against the expect list.** After the fixes a stale expect entry should show as an unmatched or unexpected entry rather than a silent pass. Both a clean check and the temp-path `--write-expect` diff settle it.
- **The deadnix list names one line per file** and a line may have moved since the spec was written. The check is the protector run against the current tree, not the spec's line numbers.

## Dependencies

None. The protector stack, the expect file and the policy bundles are already on `main`; no code seam is shared with an open work item. The open `nixfmt` entries are independent.

## Approach

Fix the three groups in one change, because the acceptance is one clean protector run over one expect list. The shell edits are live behaviour and the lambda edits are dead-binding cleanup; the developer chooses their order. Delete exactly the three groups' entries from `.protector/expect.nix` by hand rather than regenerating the file, so the formatting entries are provably untouched.

Verify by evaluating the touched flakes and layers, parsing `.gitlab-ci.yml` as YAML to compare the three changed jobs' commands against `main`, exercising the preview-origin lookup and the admin-token guard on both their success and failure paths, and running `protector check` on the result. No new automated test suite is warranted for configuration and dead-binding edits; the existing types, lint and test checks must stay green.

## Acceptance criteria

- Given a failing preview-name lookup, when `deploy_review` runs, then the job stops at the lookup before exporting `RELAY_PUBLIC_ORIGIN` or deploying, and no preview origin of `https://.slopkit.dev` is used.
- Given a successful lookup returning a name, when `deploy_review` runs, then the exported origin is `https://<name>.slopkit.dev` as before, and the comment explaining which host it must name is still there.
- No `.gitlab-ci.yml` job script item is a YAML block scalar. `flake-checks` runs the same `nix build` command with the same six check arguments as before, and the `kit:ensure-identities` guard exits 1 with the same message when `KIT_ADMIN_TOKEN` is empty and continues when it is set.
- Every lambda named in decision 3 of the spec binds only attributes it reads, every caller still evaluates, a pattern left with nothing bound keeps `{ ... }`, and every other catch-all stays where it was.
- `.protector/expect.nix` contains none of the 23 entries for these three groups, the 28 `nixfmt/nixfmt` entries are unchanged, and a protector check of the branch reports no finding from the three groups and no unexpected finding.
- Every touched flake and layer evaluates to the same outputs as `main`; no flake input, package, module option, or job outside the three changes differs.
- `npm run check:types`, `npm run lint` and `npm test` remain green in `devenv shell`.

## Proof

- `protector check --dir . --gate ci` in `devenv shell`: the three groups' findings absent, no unexpected finding, the 28 formatting entries still accepted. A comparison run `protector check --dir . --write-expect /tmp/expect-next.nix` with `diff -u .protector/expect.nix /tmp/expect-next.nix` confirms only the 23 intended entries are gone and no other finding's digest moved.
- A shell run of the `deploy_review` origin lines under `bash -e` in a scratch worktree: with `scripts/relay-preview-name.sh` replaced by `exit 1`, the shell stops before `RELAY_PUBLIC_ORIGIN` is set; with the real script, the exported value equals the old expression's value.
- A YAML parse of `.gitlab-ci.yml` compared with `main`: no block-scalar script item; the `flake-checks` script list carries the same `nix build` command and six check arguments; for `kit:ensure-identities` the guard run with an empty token exits 1 with the same stderr message, and with a set token it proceeds to the next script item.
- Evaluation of the root flake's role packages and layer roots (or the `flake-checks` derivations built) shows no evaluation error for any touched role flake or layer module, and outputs match `main`.
- The MR pipeline's `test-node` and `flake-checks` jobs are green, and `npm run check:types`, `npm run lint` and `npm test` pass in `devenv shell`.

## Open decisions

None.
