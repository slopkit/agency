#!/usr/bin/env bash
# Merge the merge request's target branch into the checkout, so the fast gate
# tests the tree that would land rather than the branch tip.
#
#   CI_PIPELINE_SOURCE=merge_request_event \
#   CI_MERGE_REQUEST_TARGET_BRANCH_NAME=main \
#     scripts/ci-merge-target.sh
#
# Merged results pipelines are Premium and this instance is CE, so "run the
# tests on the merge" is a step here. The failure this closes: `!204` was green
# on its own head `649b3f53`, and its merge into `main` (`3bd7a624`) duplicated
# a block of declarations because both sides had added the same block in
# different places. Git joined both additions without a conflict, so the branch
# stayed green on a tree that never existed on `main`.
#
# Three rules, and the length of this script is what keeps each one true:
#
#   - Anything that would make the merge impossible fails the job loudly. A
#     gate that quietly skips itself is the bug this exists to fix, so the one
#     silent-by-design outcome is "this is not a merge request pipeline", and
#     even that prints a line.
#   - No resolution is attempted, ours or theirs. A merge step that guesses is
#     a merge step that can guess green.
#   - The merge happens before `npm ci` (see `test-node` in `.gitlab-ci.yml`),
#     so a lockfile change on the target is the lockfile that gets installed.
#
# The checkout may be shallow (CI's `GIT_DEPTH`), and a shallow tree has no
# common ancestor with a target it never fetched: the merge would be either a
# refusal or a fast-forward-shaped guess. So a missing merge base in a shallow
# checkout unshallows once, and a missing merge base after that is a failure
# with what was tried named in the trace.
#
# `origin` is the project the pipeline runs in, which is where the target branch
# lives for every merge request here. A fork's MR would point origin at the
# fork, so `CI_MERGE_REQUEST_TARGET_REMOTE` exists to name the upstream instead.

set -euo pipefail

target="${CI_MERGE_REQUEST_TARGET_BRANCH_NAME:-}"
source_kind="${CI_PIPELINE_SOURCE:-unknown}"

if [ "$source_kind" != "merge_request_event" ]; then
  echo "gate: merge=skipped source=${source_kind} (not a merge request pipeline)"
  exit 0
fi

if [ -z "$target" ]; then
  echo "gate: ERROR merge request pipeline with no CI_MERGE_REQUEST_TARGET_BRANCH_NAME" >&2
  exit 1
fi

remote="${CI_MERGE_REQUEST_TARGET_REMOTE:-origin}"
ref="refs/heads/${target}"
tracking="refs/remotes/${remote}/${target}"

fetch_target() {
  # --no-tags and an explicit refspec: the target's branch, not the remote's
  # default.
  git fetch --no-tags "$@" "$remote" "+${ref}:${tracking}"
}

if ! fetch_target; then
  echo "gate: ERROR could not fetch ${target} from ${remote}" >&2
  exit 1
fi

merge_base() {
  git merge-base HEAD "$tracking" 2>/dev/null || true
}

base="$(merge_base)"
if [ -z "$base" ] && [ -f "$(git rev-parse --git-dir)/shallow" ]; then
  # The checkout is shallow and the target's history stops before the fork
  # point. Deepening by a guessed amount is a guess; the full history is the
  # one answer that makes the next merge-base a real three-way join.
  echo "gate: no merge base with ${target} in the shallow checkout, fetching full history"
  if ! fetch_target --unshallow; then
    echo "gate: ERROR could not unshallow the checkout" >&2
    exit 1
  fi
  base="$(merge_base)"
fi

if [ -z "$base" ]; then
  echo "gate: ERROR no common history between this branch and ${target}" >&2
  echo "gate: refusing to check the branch tip instead; a merge that cannot be built is not a merge that passed" >&2
  exit 1
fi

# --no-commit leaves the merged tree in the working directory without inventing
# a commit, and --no-ff is what makes --no-commit legal when the branch could
# fast-forward: the point is to test the join, which a fast-forward would skip.
# Git refuses to prepare a merge with no identity configured, and nothing here
# is ever committed, so the identity is a placeholder rather than an author.
if ! git -c user.name=kit-gate -c user.email=gate@slopkit.invalid \
  merge --no-commit --no-ff -q "$tracking"; then
  conflicts="$(git diff --name-only --diff-filter=U | sort -u)"
  if [ -n "$conflicts" ]; then
    echo "gate: ERROR the merge with ${target} conflicts; no resolution attempted:" >&2
    printf '%s\n' "$conflicts" | while IFS= read -r path; do
      echo "gate:   conflict ${path}" >&2
    done
    git merge --abort || true
    exit 1
  fi
  # No conflicting paths, so git stopped for a reason that is not a content
  # conflict (an untracked file in the way, an unmerged index). Still a refusal.
  echo "gate: ERROR the merge with ${target} was refused without naming a conflict:" >&2
  git status --short >&2 || true
  git merge --abort || true
  exit 1
fi

echo "gate: merge=ok target=${target}" \
  "target_sha=$(git rev-parse --short=8 "$tracking")" \
  "base=$(git rev-parse --short=8 "$base")"
