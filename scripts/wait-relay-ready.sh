#!/usr/bin/env bash
# Wait until kit-relay /health is ok and (when CI_COMMIT_SHA is set) reports
# that commit — so we do not race an older Ready pod after deploy.
#
# Usage:
#   RELAY_BASE=https://relay.slopkit.dev ./scripts/wait-relay-ready.sh
#   # or with KIT_WEBHOOK_URL ending in /hooks/gitlab
set -euo pipefail

RELAY_BASE="${RELAY_BASE:-}"
if [ -z "$RELAY_BASE" ] && [ -n "${KIT_WEBHOOK_URL:-}" ]; then
  RELAY_BASE="${KIT_WEBHOOK_URL%/hooks/gitlab}"
fi
if [ -z "$RELAY_BASE" ]; then
  echo "ERROR: set RELAY_BASE or KIT_WEBHOOK_URL" >&2
  exit 1
fi

WANT_SHA="${RELAY_EXPECT_SHA:-${CI_COMMIT_SHA:-}}"
# Up to ~5 minutes: image pull + rollout while old replica still serves /health.
ATTEMPTS="${RELAY_READY_ATTEMPTS:-50}"
SLEEP_S="${RELAY_READY_SLEEP_S:-6}"

echo "waiting for relay at ${RELAY_BASE}" \
  "${WANT_SHA:+(commit ${WANT_SHA})}"

for i in $(seq 1 "$ATTEMPTS"); do
  body="$(curl -fsS "${RELAY_BASE}/health" 2>/dev/null || true)"
  if echo "$body" | grep -q ok; then
    if [ -z "$WANT_SHA" ] || echo "$body" | grep -q "$WANT_SHA"; then
      echo "relay ready: ${body}"
      exit 0
    fi
    echo "relay healthy but wrong revision (got: ${body})… ($i/${ATTEMPTS})"
  else
    echo "waiting for relay… ($i/${ATTEMPTS})"
  fi
  sleep "$SLEEP_S"
done

echo "ERROR: relay not ready at ${RELAY_BASE}" \
  "${WANT_SHA:+(expected commit ${WANT_SHA})}" >&2
curl -fsS "${RELAY_BASE}/health" >&2 || true
exit 1
