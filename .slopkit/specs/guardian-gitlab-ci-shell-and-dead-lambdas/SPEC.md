---
title: GitLab CI shell findings and dead Nix lambdas leave the expect list
kind: spec
mr_iid: 336
---
# GitLab CI shell findings and dead Nix lambdas leave the expect list

Guardian review, 2026-12-19, on main `e3d2cee`. The protector layout is current
(`.protector/stack.nix`, `.protector/expect.nix`, and the generated flake are in
place, with no legacy root files), so today's work is the backlog.

When the layout landed in !325, `protector check --write-expect` recorded 51
suppressions in `.protector/expect.nix`: 21 `deadnix/unused-lambda-pattern`, 28
`nixfmt/nixfmt`, one `gitlab-ci/no_heredocs`, and one `gitlab-ci/shellcheck`.
This spec takes the three groups whose failure or dead code can hide a real
problem. The 28 formatting entries stay for a later review.

## Problem Statement

The shellcheck entry is a live shell bug in `.gitlab-ci.yml`. The `deploy_review`
job builds its preview origin with `export RELAY_PUBLIC_ORIGIN="https://$(bash
scripts/relay-preview-name.sh).slopkit.dev"`. ShellCheck reports SC2155 on that
line (`.gitlab-ci.yml:486`): combining `export` with a command substitution
masks the command's exit status. If `relay-preview-name.sh` fails, the job keeps
running with `https://.slopkit.dev` as the preview origin, and the preview
sign-in and readiness gate use the wrong host instead of failing where the
error happened. The comment above the line says the origin must point at the
preview's own host.

The `no_heredocs` entry is two YAML block scripts (`|`) in `.gitlab-ci.yml`:
the `flake-checks` `nix build` command at lines 183 to 190, and the
`kit:ensure-identities` `KIT_ADMIN_TOKEN` guard at lines 802 to 806. A block
scalar carries multi-line shell inside YAML, where an indentation slip changes
the command without looking like a shell edit. Both blocks are one command or
one small guard that a single-line script entry can carry.

The 21 `deadnix/unused-lambda-pattern` entries are unused bindings in Nix lambda
patterns across role and layer flakes. Most are `self` in an `outputs` lambda,
`lib`/`layers` in a layer module, or the unused `description` argument in
`agents/role-outputs.nix`. They are dead code: they claim a dependency the
lambda never reads, and they hide the moment a binding stops being used.

## Solution

All three groups are fixed and their `.protector/expect.nix` entries are
deleted. The preview origin is resolved before it is exported, so a failed name
lookup stops the job. No `.gitlab-ci.yml` script is a YAML block scalar. No
listed Nix file has an unused lambda binding. Successful runs behave exactly as
they do today, and no new suppression replaces an old one.

## User Stories

1. As a maintainer reviewing a red `deploy_review`, I want a failed preview
   name lookup to fail the job at that command, so I do not chase a preview
   deployed to `https://.slopkit.dev`.
2. As a reader of `.gitlab-ci.yml`, I want each script command on one line, so
   a whitespace edit cannot change which shell runs.
3. As a maintainer of the role and layer flakes, I want lambda patterns to bind
   only what they read, so an unused dependency is visible instead of carried
   by silence.

## Implementation Decisions

**Items in scope.** Each item below names its `.protector/expect.nix` entries
(policy, subject, line), the guessed consequence, the exact refactor, and the
acceptance test.

### 1. `gitlab-ci/shellcheck`, subject `.gitlab-ci.yml`, line 486

- **Consequence:** high. SC2155 masks the failure of
  `scripts/relay-preview-name.sh` in `deploy_review`; the exported origin can
  become `https://.slopkit.dev` and the OAuth origin and readiness gate then
  point at the wrong host.
- **Refactor:** in `.gitlab-ci.yml`, split the command substitution from the
  export inside `deploy_review`'s `script:`: assign the script output to
  `relay_origin` on one line, then export
  `RELAY_PUBLIC_ORIGIN="https://${relay_origin}.slopkit.dev"` on the next. The
  two lines run in the same job shell, so the successful path is unchanged. The
  existing comment above the line still explains which host the origin must
  name.
- **Acceptance:** the source digest for `gitlab-ci/shellcheck` is no longer
  reported by `protector check`, its expect entry is deleted, and a
  `gitlab-ci-verify` shellcheck run on `.gitlab-ci.yml` reports no findings.

### 2. `gitlab-ci/no_heredocs`, subject `.gitlab-ci.yml`, lines 183 to 190 and 802 to 806

- **Consequence:** medium. Two multi-line shell blocks sit in YAML scalars where
  an indentation change alters the command without a shell diff; the guard at
  lines 802 to 806 is the only thing that stops `kit:ensure-identities` from
  running without an admin token.
- **Refactor:** in `.gitlab-ci.yml`, replace each `- |` script item with one
  single-line script item.
  - `flake-checks`: one `nix build --no-link --print-out-paths --inputs-from .`
    command carrying the six `.#checks.x86_64-linux.*` arguments, separated by
    spaces instead of backslash continuations.
  - `kit:ensure-identities`: one single-quoted YAML scalar holding
    `if [ -z "${KIT_ADMIN_TOKEN}" ]; then echo "KIT_ADMIN_TOKEN is empty: set
    the group variable on slopkit to an instance-admin PAT with api scope" >&2;
    exit 1; fi`.
- **Acceptance:** `.gitlab-ci.yml` contains no `|` or `>` block script items;
  the `gitlab-ci/no_heredocs` finding is no longer reported and its expect
  entry is deleted; parsing the file yields the same commands as today (the
  guard still exits 1 with the same message when the token is empty).

### 3. `deadnix/unused-lambda-pattern`, 21 subjects

- **Consequence:** medium to minor. The bindings are dead code; each one makes a
  lambda appear to depend on an input it never reads. Listing all 21 entries:
  - `agents/role-outputs.nix` (line 3, `description`)
  - `layers/agency/flake.nix` (line 3, `self`)
  - `layers/brave-search/default.nix` (line 2, `lib`, `layers`, `pkgs`)
  - `layers/brave-search/flake.nix` (line 4, `self`)
  - `layers/chromium/flake.nix` (line 3, `self`)
  - `layers/devenv/default.nix` (line 14, `lib`, `layers`)
  - `layers/devenv/flake.nix` (line 4, `self`)
  - `layers/fetched-skills/flake.nix` (line 3, `self`)
  - `layers/memory-flat-wiki/flake.nix` (line 7, `self`)
  - `layers/operator-kit/flake.nix` (line 4, `self`)
  - `layers/operator-skills/flake.nix` (line 3, `self`)
  - `layers/persona-documenter/flake.nix` (line 3, `self`)
  - `layers/protector/default.nix` (line 4, `lib`, `layers`)
  - `layers/protector/flake.nix` (line 6, `self`)
  - `layers/quickpage/default.nix` (line 16, `layers`)
  - `layers/quickpage/flake.nix` (line 3, `self`)
  - `layers/review-writing/default.nix` (line 6, `layers`)
  - `layers/review-writing/flake.nix` (line 3, `self`)
  - `layers/slopkit-feedback/flake.nix` (line 3, `self`)
  - `layers/writing/default.nix` (line 12, `layers`)
  - `layers/writing/flake.nix` (line 3, `self`)
- **Refactor:** remove each unused binding from its lambda pattern, keeping the
  `...` catch-all where callers pass an attrset with more attributes (the
  `outputs` lambdas and the layer modules). Where a pattern would become `{
  ... }:` it keeps the ellipsis. No exported output changes.
- **Acceptance:** `protector check` reports none of these 21
  `deadnix/unused-lambda-pattern` findings and all 21 expect entries are
  deleted; every listed flake and layer still evaluates to the same outputs.

## Testing Decisions

No new automated tests are needed: these are configuration and dead-binding
refactors. Proof is the project's own checks in `devenv shell` (`npm run
check:types`, `npm run lint`, `npm test`) plus a protector run that shows the
scope entries gone and no unexpected violations. For `.gitlab-ci.yml`, parse the
file as YAML and confirm the `deploy_review`, `flake-checks`, and
`kit:ensure-identities` script command lists carry the same commands apart from
the two-line origin assignment. Testers should check for regressions on a
running MR pipeline.

## Out of Scope

- The 28 `nixfmt/nixfmt` expect entries; formatting only, left for a later
  guardian review.
- Adding the `slopkit/protector/check` CI gate, which !325 named as a separate
  step.
- Any change to `.protector/stack.nix` pins or the generated
  `.protector/flake.nix`/`.protector/flake.lock`.
- Adding, relaxing, or re-silencing any expect entry.
