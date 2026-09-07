#!/usr/bin/env bash
# Resolve KIT_WEBHOOK_URL for this MR's kit-relay preview (Push review dotenv),
# then wait until /health is ok.
#
# Prefer PUSH_ENVIRONMENT_URL from deploy_review's push-environment.env.
# Fallbacks: CI_COMMIT_REF_SLUG → kit-relay-rev-<slug>.slopkit.dev, else leave KIT_WEBHOOK_URL as-is.
#
# Usage (CI):  source scripts/kit-preview-webhook.sh
#              ./scripts/kit-preview-webhook.sh   # still exports when sourced; when executed, prints URL
set -euo pipefail

ROOT_DOMAIN="${PUSH_ROOT_DOMAIN:-slopkit.dev}"
APP_BASE="${KIT_RELAY_APP_NAME:-kit-relay}"

if [ -n "${PUSH_ENVIRONMENT_URL:-}" ]; then
  KIT_WEBHOOK_URL="${PUSH_ENVIRONMENT_URL%/}/hooks/gitlab"
elif [ -n "${CI_COMMIT_REF_SLUG:-}" ]; then
  KIT_WEBHOOK_URL="https://${APP_BASE}-rev-${CI_COMMIT_REF_SLUG}.${ROOT_DOMAIN}/hooks/gitlab"
fi

if [ -z "${KIT_WEBHOOK_URL:-}" ]; then
  echo "ERROR: KIT_WEBHOOK_URL unset (need PUSH_ENVIRONMENT_URL, CI_COMMIT_REF_SLUG, or KIT_WEBHOOK_URL)" >&2
  exit 1
fi

export KIT_WEBHOOK_URL
echo "KIT_WEBHOOK_URL=${KIT_WEBHOOK_URL}"

RELAY_BASE="${KIT_WEBHOOK_URL%/hooks/gitlab}"
# shellcheck source=scripts/wait-relay-ready.sh
# When executed (not sourced), still run the wait; when sourced from CI, invoke.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
# Prefer this MR's SHA so we do not hit a stale preview pod.
export RELAY_EXPECT_SHA="${RELAY_EXPECT_SHA:-${CI_COMMIT_SHA:-}}"
bash "${SCRIPT_DIR}/wait-relay-ready.sh"
