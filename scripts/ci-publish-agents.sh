#!/usr/bin/env bash
# Download the latest `rig` CLI and publish (or dry-run) Agency role images
# against slopkit/rig main. No slopkit-rig checkout.
#
# The Rust `rig` CLI has no `push` verb; `push` was folded into `publish`:
#   rig publish <REF> <PATH>   (single image -> S3/repo)
set -euo pipefail

ROLES=(scaffolder planner developer reviewer tester documenter steward guardian)
HOST="${RIG_IMAGE_HOST:-repo.slopkit.dev}"
TAG="${RIG_TAG:-${CI_COMMIT_SHORT_SHA:-dev}}"
DRY="${RIG_PUBLISH_DRY_RUN:-}"
RIG_CLI_URL="${RIG_CLI_URL:?set RIG_CLI_URL to the compiled rig download}"
KIT_FLAKE="${KIT_FLAKE:-git+https://gitlab.techtailors.net/slopkit/rig?ref=main}"

export RIG_ROOT="${RIG_ROOT:-$PWD}"

echo "lock kit flake to latest ${KIT_FLAKE}"
nix flake update kit --override-input kit "$KIT_FLAKE"
for role in "${ROLES[@]}"; do
  nix flake lock "./agents/agency-${role}" \
    --override-input kit "$KIT_FLAKE" \
    --update-input kit
done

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

if [[ -n "$DRY" ]]; then
  echo "dry-run: nix build ./agents/agency-developer against latest kit (no S3)"
  nix build --no-write-lock-file "./agents/agency-developer#default" -o .agent-dry
  nix build --no-write-lock-file "./agents/agency-developer#root" -o .agent-root
  test -f .agent-dry/compose.json
  # Runtime binds this root at /. The module path Flue loads must be in it.
  test -f .agent-root/lib/node_modules/@slopkit/agency/src/agents/developer.ts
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
# .env values so its env provider is configured. (Mirrors slopkit/rig's job.)
set -a
. ./.env
set +a

for role in "${ROLES[@]}"; do
  echo "publish ${HOST}/agency-${role}:${TAG}"
  ./rig publish "${HOST}/agency-${role}:${TAG}" "./agents/agency-${role}"
done
