#!/usr/bin/env bash
# Download the released `rig` CLI and publish (or dry-run) Agency role images.
# No slopkit-rig checkout. Nix on PATH (discworld) or Rig's own prefix.
set -euo pipefail

ROLES=(scaffolder planner developer reviewer tester)
HOST="${RIG_IMAGE_HOST:-repo.slopkit.dev}"
TAG="${RIG_TAG:-${CI_COMMIT_SHORT_SHA:-dev}}"
DRY="${RIG_PUBLISH_DRY_RUN:-}"
RIG_CLI_URL="${RIG_CLI_URL:?set RIG_CLI_URL to the compiled rig download}"

export RIG_ROOT="${RIG_ROOT:-$PWD}"

echo "download rig from $RIG_CLI_URL"
if ! curl -fsSL \
  ${CI_JOB_TOKEN:+-H "JOB-TOKEN: ${CI_JOB_TOKEN}"} \
  "$RIG_CLI_URL" -o ./rig; then
  echo "ERROR: rig CLI download failed. slopkit/rig publish-cli must upload packages/generic/rig/latest/rig-linux-x64"
  exit 1
fi
chmod +x ./rig
./rig help >/dev/null

if [[ -n "$DRY" ]]; then
  echo "dry-run: composing agency-developer (no S3 push)"
  ./rig compose agency-developer
  exit 0
fi

umask 077
cat > .env <<EOF
AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY_ID:?set AWS_ACCESS_KEY_ID in GitLab CI variables}
AWS_SECRET_ACCESS_KEY=${AWS_SECRET_ACCESS_KEY:?set AWS_SECRET_ACCESS_KEY in GitLab CI variables}
AWS_REGION=${AWS_REGION:-us-east-1}
AWS_DEFAULT_REGION=${AWS_DEFAULT_REGION:-${AWS_REGION:-us-east-1}}
AWS_ENDPOINT_URL=${AWS_ENDPOINT_URL:-}
AWS_SESSION_TOKEN=${AWS_SESSION_TOKEN:-}
EOF

for role in "${ROLES[@]}"; do
  echo "publish ${HOST}/agency-${role}:${TAG}"
  ./rig push "${HOST}/agency-${role}:${TAG}" "./agents/${role}"
done
