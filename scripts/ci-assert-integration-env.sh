#!/usr/bin/env bash
# Fail the live integration job early when the credentials it needs are missing.
#
# Reads: GITLAB_GROUP_ACCESS_TOKEN, KIT_WEBHOOK_URL (printed, not secret).
set -euo pipefail

if [ -z "${GITLAB_GROUP_ACCESS_TOKEN:-}" ]; then
  echo "ERROR: GITLAB_GROUP_ACCESS_TOKEN not set" >&2
  exit 1
fi
if [ -z "${KIT_WEBHOOK_URL:-}" ]; then
  echo "ERROR: KIT_WEBHOOK_URL unset" >&2
  exit 1
fi
echo "KIT_WEBHOOK_URL=${KIT_WEBHOOK_URL}"
