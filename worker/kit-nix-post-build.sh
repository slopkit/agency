#!/bin/sh
# Nix post-build-hook: copy realized outputs into the PVC file binary cache.
set -eu
CACHE="${KIT_NIX_CACHE:-/var/lib/kit-agent/nix-cache}"
mkdir -p "$CACHE"
# "$@" is the list of store paths just built.
exec nix copy --to "file://${CACHE}?compression=zstd" "$@"
