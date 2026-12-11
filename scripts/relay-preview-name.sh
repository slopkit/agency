#!/usr/bin/env bash
# Prints the app name SlopKit Push gives the kit-relay review app for a branch
# slug: `kit-relay-rev-<slug>` cut to 63 characters (the DNS label limit for a
# non-static app), with a trailing '-' dropped. The preview's host is that name
# plus `.slopkit.dev`, so a long branch slug is truncated and the host the job
# asks for has to be truncated the same way.
#
# Mirrors push_preview_dns_label / push_preview_app_name in slopkit/push
# `ci/preview.sh`; keep the two in step.
#
# Usage: relay-preview-name.sh [slug]   (default: $CI_COMMIT_REF_SLUG)
set -euo pipefail

base="kit-relay"
limit=63

dns_label() {
  local s="${1:?}"
  s="$(printf '%s' "$s" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-')"
  while [[ "$s" == *--* ]]; do s="${s//--/-}"; done
  s="${s#-}"
  s="${s%-}"
  printf '%s' "$s"
}

slug="$(dns_label "${1:-${CI_COMMIT_REF_SLUG:?slug argument or CI_COMMIT_REF_SLUG is required}}")"
name="${base}-rev-${slug}"
name="$(printf '%s' "$name" | cut -c1-"$limit")"
name="${name%-}"
printf '%s\n' "$name"
