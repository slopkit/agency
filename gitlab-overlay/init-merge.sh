#!/bin/sh
# Copy GitLab's app/views, then copy the kit overlay on top.
set -eu

SRC="${GITLAB_VIEWS:-/srv/gitlab/app/views}"
OUT="${MERGED_VIEWS:-/merged-views}"
OVERLAY="${OVERLAY:-/overlay}"

if [ ! -d "$SRC" ]; then
  echo "merge-views: missing $SRC" >&2
  exit 1
fi

mkdir -p "$OUT"
cp -a "$SRC/." "$OUT/"

if [ -d "$OVERLAY/app/views" ]; then
  cp -a "$OVERLAY/app/views/." "$OUT/"
elif [ -d "$OVERLAY" ] && [ "$(ls -A "$OVERLAY" 2>/dev/null || true)" ]; then
  echo "merge-views: overlay has no app/views; copying tree as-is" >&2
  cp -a "$OVERLAY/." "$OUT/"
fi

echo "merge-views: merged $SRC + $OVERLAY -> $OUT"
