#!/usr/bin/env bash
# Download the latest `rig` CLI and publish (or dry-run) Agency images against
# slopkit/rig main. No slopkit-rig checkout: the CLI is the contract, so the
# workspace/agent input locks, the image build, and the publish all go through
# `rig` rather than hand-rolled nix invocations.
set -euo pipefail

HOST="${RIG_IMAGE_HOST:-repo.slopkit.dev}"
TAG="${RIG_TAG:-${CI_COMMIT_SHORT_SHA:-dev}}"
SYSTEM="${RIG_SYSTEM:-x86_64-linux}"
DRY="${RIG_PUBLISH_DRY_RUN:-}"
RIG_CLI_URL="${RIG_CLI_URL:?set RIG_CLI_URL to the compiled rig download}"
KIT_FLAKE="${KIT_FLAKE:-git+https://gitlab.techtailors.net/slopkit/rig?ref=main}"

# This run's start, taken once and before anything is published: the read-back
# compares every tag's registry timestamp with it. CI_PIPELINE_CREATED_AT is the
# pipeline's own clock; a local run falls back to now, which is the same thing
# for a one-script run.
STARTED="${CI_PIPELINE_CREATED_AT:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"

# A budget belongs to the call that can hang, not to the job that contains it.
# The job's `timeout:` is the outer backstop and the anonymous verdict this
# change exists to replace: a wedged `rig` call inside it prints one intent line
# and then nothing until the runner kills the whole job two hours later. Each
# hangable call gets its own bound, printed before it starts, so a wedge ends in
# a line naming the step, the role and the budget while someone is still working.
#
# The warm path is 21 to 43 s. Ten times the worst of that is 430 s, so the two
# build-shaped bounds sit an order of magnitude above it and well below the 2h
# job timeout. The dry run builds one image and gets the shorter bound; a role
# publish writes tags for the same 21 to 43 s normally, near ten minutes.
# Overridable so a check can trip a bound in seconds.
UPDATE_BUDGET="${KIT_PUBLISH_UPDATE_BUDGET:-600}"
BUILD_BUDGET="${KIT_PUBLISH_BUILD_BUDGET:-600}"
ROLE_BUDGET="${KIT_PUBLISH_ROLE_BUDGET:-900}"
# A bound alone lets a child that ignores TERM survive it; the grace is what
# ends such a child. `timeout --kill-after` sends KILL once the grace is up.
KILL_GRACE="${KIT_PUBLISH_KILL_GRACE:-30}"

# Every bound is coreutils `timeout`. Name a missing one here rather than
# letting ten roles' publishes fail with 127 and call it a registry problem.
if ! command -v timeout >/dev/null 2>&1; then
  echo "ERROR: coreutils timeout not found; every rig call below is bounded with it"
  exit 1
fi

# First line of the trace: which ref, which commit, dry-run or publish. The
# dry-run exit sits several dozen lines into the log, so without this a green
# MR job and a real publish read the same at the top.
echo "publish-agents ref=${CI_COMMIT_REF_NAME:-?} sha=${CI_COMMIT_SHA:-?} mode=$([[ -n "$DRY" ]] && echo dry-run || echo publish) started=$STARTED"
echo "budgets: update=${UPDATE_BUDGET}s build=${BUILD_BUDGET}s role=${ROLE_BUDGET}s grace=${KILL_GRACE}s"

# One bounded `rig` call. Prints the step and its budget first, so the trace
# says what it was waiting for; on a trip prints a line naming the step and the
# budget and returns 124, which the caller reports as a budget rather than as a
# plain `rig` failure. `out`, when non-empty, keeps a copy of the call's output
# while still printing it: the layer-reuse lines live in `rig`'s stderr and only
# a kept copy can be read back.
bounded() { # budget label out cmd...
  local budget="$1" label="$2" out="$3" status=0
  shift 3
  echo "rig call: ${label} budget=${budget}s grace=${KILL_GRACE}s"
  if [[ -n "$out" ]]; then
    timeout --kill-after="$KILL_GRACE" "$budget" "$@" 2>&1 | tee "$out" || status=$?
  else
    timeout --kill-after="$KILL_GRACE" "$budget" "$@" || status=$?
  fi
  # 124 is the budget itself, 137 the KILL the grace sent after TERM was
  # ignored. Anything else is the call's own verdict and is passed through.
  if [[ $status -eq 124 || $status -eq 137 ]]; then
    echo "ERROR: ${label} exceeded its ${budget}s budget; killed after a ${KILL_GRACE}s grace"
    return 124
  fi
  return "$status"
}

export RIG_ROOT="${RIG_ROOT:-$PWD}"

echo "download rig from $RIG_CLI_URL"
if ! curl -fsSL \
  -H "Cache-Control: no-cache" \
  ${CI_JOB_TOKEN:+-H "JOB-TOKEN: ${CI_JOB_TOKEN}"} \
  "$RIG_CLI_URL" -o ./rig; then
  echo "ERROR: rig CLI download failed. slopkit/rig publish-cli must upload packages/generic/rig/latest/rig-linux-x64"
  exit 1
fi
chmod +x ./rig
./rig help >/dev/null

# The workspace update fetches the kit flake and can hang on the network just as
# a publish can, so it is bounded too: `set -e` ends the run on its trip, and the
# line above the exit names it.
echo "update workspace and agent flake inputs"
bounded "$UPDATE_BUDGET" "workspace update (kit input)" "" \
  ./rig workspace update --input kit --ref "$KIT_FLAKE"

if [[ -n "$DRY" ]]; then
  echo "dry-run: build agency-developer against latest kit (no S3)"
  bounded "$BUILD_BUDGET" "dry-run build agency-developer" "" \
    ./rig agent build agency-developer --system "$SYSTEM" || exit $?
  exit 0
fi

umask 077
cat > .env <<EOF
AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY_ID:?set AWS_ACCESS_KEY_ID in GitLab CI variables}
AWS_SECRET_ACCESS_KEY=${AWS_SECRET_ACCESS_KEY:?set AWS_SECRET_ACCESS_KEY in GitLab CI variables}
AWS_REGION=${AWS_REGION:-garage}
AWS_DEFAULT_REGION=${AWS_DEFAULT_REGION:-${AWS_REGION:-garage}}
AWS_ENDPOINT_URL=${AWS_ENDPOINT_URL:-https://s3.slopkit.dev}
AWS_SESSION_TOKEN=${AWS_SESSION_TOKEN:-}
EOF

# The Rust `rig publish` resolves S3 credentials through SecretSpec; export the
# .env values so its env provider is configured.
set -a
. ./.env
set +a

# The publish loop's role list is the workspace itself: every directory under
# agents/. A list typed into this script is what cost four images a day — the
# version that pinned `--all` was one role short and blessed the skip.
ROLES=()
for dir in agents/agency-*/; do
  [[ -d "$dir" ]] || continue
  role="${dir#agents/agency-}"
  ROLES+=("${role%/}")
done
if [[ ${#ROLES[@]} -eq 0 ]]; then
  echo "ERROR: no agents/agency-* directories to publish"
  exit 1
fi
echo "publish ${#ROLES[@]} roles by name: ${ROLES[*]}"

# Production references the agents as `repo.slopkit.dev/agency-<role>:latest`, so
# every role gets the moving tag and the immutable revision tag. `rig publish`
# skips an agent composing a `publish = false` layer (chromium) under `--all` and
# says so only on stdout, so each role is published by name instead: the layer is
# uploaded together with its agent, and the tester is no longer an exception.
# A named ref takes one tag per call, hence two calls per role.
#
# One role's failure does not stop the rest: the loop collects failures and the
# job ends red naming every role it could not publish.
#
# The heavy half of the developer, reviewer, operator and tester images is the
# chromium → agent-browser chain, and it is already published as layer images of
# its own. A named publish of an agent publishes every layer that agent composes,
# and the CLI skips one whose store path the registry already holds, saying so:
#
#   rig: layer agent-browser: unchanged (/nix/store/…)
#
# That line is the reuse, so it is read back for every browser layer of every
# role: a layer that was written again is a closure fetch and an upload this job
# must show by name rather than hide in its wall clock. There is deliberately no
# `rig pull` step: `rig pull` realizes a layer image into rig's own data store
# and `rig layer add` declares a flake input, while these layers come from the
# kit flake — neither feeds this build.
BROWSER_LAYERS=(agent-browser chromium)
REUSED_LAYERS=0
NOT_REUSED_LAYERS=()

# One publish, with its output kept: the reuse lines are only in rig's stderr.
# Bounded like every other hangable call, and the bound prints the ref it gave
# up on, so a wedged registry write names its role instead of the job timeout.
publish_ref() { # ref out
  bounded "$ROLE_BUDGET" "publish $1" "$2" ./rig publish "$1" --system "$SYSTEM"
}

# The store path the CLI reported for an unchanged layer, or nothing.
unchanged_store_path() { # layer out
  sed -nE "s/^rig: layer $1: unchanged \(([^)]*)\).*/\1/p" "$2" | head -n 1
}

# Say which browser layers this publish reused, and which it wrote again.
report_layer_reuse() { # role out
  local role="$1" out="$2" layer path
  for layer in "${BROWSER_LAYERS[@]}"; do
    if path="$(unchanged_store_path "$layer" "$out")" && [[ -n "$path" ]]; then
      echo "reused layer ${layer} for ${role} (${path})"
      REUSED_LAYERS=$((REUSED_LAYERS + 1))
    elif grep -q "^rig: layer ${layer}:" "$out"; then
      echo "WARNING: layer ${layer} was not reused for ${role}: this publish wrote a new copy"
      NOT_REUSED_LAYERS+=("${role}:${layer}")
    fi
  done
}

free_space() {
  df -h . | awk 'NR==2 { print $4 }'
}

echo "disk free before publish: $(free_space)"
FAILED=()
for role in "${ROLES[@]}"; do
  for tag in latest "$TAG"; do
    ref="$HOST/agents/agency-${role}@${tag}"
    out="$(mktemp)"
    # No separate intent line: the bounded call prints the step, the ref and its
    # budget before it starts.
    if publish_ref "$ref" "$out"; then
      report_layer_reuse "$role" "$out"
    else
      echo "ERROR: publish failed for ${ref}"
      FAILED+=("$role")
    fi
    rm -f "$out"
  done
done
echo "disk free after publish: $(free_space)"

# Read the tags back even when a publish failed: the freshness check names the
# role whose tag is still old, and the publish failure names the role whose call
# went red, so one run's log carries both defects instead of the first hiding
# the second.
#
# Node 26 is loaded from the flake-locked nixpkgs the shell-executor jobs use;
# this job has no Node image of its own.
echo "read back ${HOST} tags against ${STARTED}"
if command -v nix >/dev/null 2>&1; then
  NODE="$(nix build --no-link --print-out-paths --inputs-from . nixpkgs#nodejs_26)/bin/node"
else
  NODE=node
fi
ROLE_ARGS=()
for role in "${ROLES[@]}"; do
  ROLE_ARGS+=(--role "$role")
done
# The commit tag is immutable: on a retry of the same commit the registry holds
# the artifact the first attempt wrote, and its older timestamp is the same
# image, not a stale one. Only a genuine commit tag gets that reading — a
# RIG_TAG override is a moving tag like `latest`.
TAG_ARGS=(--tag latest --tag "$TAG")
if [[ -n "${CI_COMMIT_SHORT_SHA:-}" && "$TAG" == "$CI_COMMIT_SHORT_SHA" ]]; then
  TAG_ARGS+=(--immutable-tag "$TAG")
fi
READ_BACK=0
"$NODE" --experimental-strip-types scripts/assert-publish-freshness.ts \
  --host "$HOST" --started "$STARTED" "${TAG_ARGS[@]}" "${ROLE_ARGS[@]}" || READ_BACK=$?

if [[ ${#FAILED[@]} -gt 0 ]]; then
  # Sorted and de-duplicated: a role whose both calls failed is named once.
  failed_roles="$(printf '%s\n' "${FAILED[@]}" | sort -u | tr '\n' ' ')"
  echo "ERROR: publish failed for roles: ${failed_roles% }"
fi
if [[ ${#NOT_REUSED_LAYERS[@]} -gt 0 ]]; then
  # Sorted and de-duplicated: a role published twice for both tags names its
  # layer once.
  not_reused="$(printf '%s\n' "${NOT_REUSED_LAYERS[@]}" | sort -u | tr '\n' ' ')"
  echo "WARNING: browser layer(s) not reused: ${not_reused% }"
fi
echo "publish-agents summary: roles=${#ROLES[@]} failed_calls=${#FAILED[@]} layers_reused=${REUSED_LAYERS} layers_not_reused=${#NOT_REUSED_LAYERS[@]} freshness=$([[ $READ_BACK -eq 0 ]] && echo ok || echo red)"
if [[ ${#FAILED[@]} -gt 0 || $READ_BACK -ne 0 ]]; then
  exit 1
fi
