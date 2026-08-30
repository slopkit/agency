#!/bin/sh
# Nix post-build-hook: copy realized outputs into the PVC file binary cache.
#
# Nix invokes this with OUT_PATHS (space-separated store paths) — not argv.
# See https://nix.dev/manual/nix/stable/command-ref/conf-file.html#conf-post-build-hook
set -eu
CACHE="${KIT_NIX_CACHE:-/var/lib/kit-agent/nix-cache}"
mkdir -p "$CACHE"

# Nothing built → nothing to cache.
[ -n "${OUT_PATHS:-}" ] || exit 0

# Soft-fail: a cache write must not fail the build that just succeeded.
# shellcheck disable=SC2086
if ! nix copy --to "file://${CACHE}?compression=zstd" $OUT_PATHS; then
  echo "kit-nix-post-build: nix copy failed (continuing)" >&2
fi
exit 0
