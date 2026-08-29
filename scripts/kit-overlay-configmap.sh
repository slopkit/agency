#!/usr/bin/env bash
# Emit a ConfigMap YAML for kubectl apply. Keys cannot be nested dirs, so the
# overlay is one tar.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
overlay="$root/gitlab-overlay/overlay"
tarfile="$(mktemp)"
trap 'rm -f "$tarfile"' EXIT
tar -C "$overlay" -cf "$tarfile" .

if base64 -w0 /dev/null >/dev/null 2>&1; then
  b64="$(base64 -w0 "$tarfile")"
else
  b64="$(base64 < "$tarfile" | tr -d '\n')"
fi

cat <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: gitlab-kit-overlay
  namespace: gitlab
binaryData:
  overlay.tar: $b64
EOF
