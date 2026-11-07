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

# First line of the trace: which ref, which commit, dry-run or publish. The
# dry-run exit sits several dozen lines into the log, so without this a green
# MR job and a real publish read the same at the top.
echo "publish-agents ref=${CI_COMMIT_REF_NAME:-?} sha=${CI_COMMIT_SHA:-?} mode=$([[ -n "$DRY" ]] && echo dry-run || echo publish)"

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

echo "update workspace and agent flake inputs"
./rig workspace update --input kit --ref "$KIT_FLAKE"

if [[ -n "$DRY" ]]; then
  echo "dry-run: build agency-developer against latest kit (no S3)"
  ./rig agent build agency-developer --system "$SYSTEM"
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

# Tags are authoritative: list every tag to write. Production references the
# agents as `repo.slopkit.dev/agency-<role>:latest`, so publish the moving tag
# and the immutable revision tag.
echo "publish ${HOST} @latest @${TAG}"
./rig publish --all "$HOST" --tag latest --tag "$TAG" --system "$SYSTEM"

# `chromium` sets `publish = false`, and `--all` drops every agent composing it,
# so the tester image would freeze at its last manual publish. Publish it by
# name after the catalog-wide pass. The layer and its closure are in the
# registry cache, but that cache is unsigned and this runner has
# `require-sigs = true`, so a trusted user must have prefetched the layer into
# the store and kept it with a GC root. Fail fast rather than spending the build
# on Chromium from source. Both tag calls are needed because `--tag` is
# `--all`-only (a named ref takes its own tag).
CHROMIUM_LAYER="$(nix eval --inputs-from . --raw 'kit#layers-chromium-root.outPath')"
if [ ! -e "$CHROMIUM_LAYER" ]; then
  echo "ERROR: $CHROMIUM_LAYER is not in the store." >&2
  echo "Prefetch it as a trusted user: nix copy --from https://$HOST/cache --no-check-sigs $CHROMIUM_LAYER" >&2
  exit 1
fi

echo "publish ${HOST} tester by name (chromium opts out of --all)"
./rig publish "$HOST/agents/agency-tester@latest" --system "$SYSTEM"
./rig publish "$HOST/agents/agency-tester@$TAG" --system "$SYSTEM"
