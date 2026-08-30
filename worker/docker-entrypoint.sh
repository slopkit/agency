#!/bin/sh
# Configure a local Nix binary cache on the worker PVC (no Cachix).
# Builds substitute from file://$KIT_NIX_CACHE; post-build-hook copies new outputs in.
set -eu

CACHE_ROOT="${KIT_NIX_CACHE:-/var/lib/kit-agent/nix-cache}"
mkdir -p "$CACHE_ROOT"

export KIT_NIX_CACHE="$CACHE_ROOT"

# Append to NIX_CONFIG without clobbering anything Push/image already set.
NIX_EXTRA="extra-substituters = file://${CACHE_ROOT}?trusted=true&priority=10
extra-trusted-substituters = file://${CACHE_ROOT}?trusted=true
post-build-hook = /usr/local/bin/kit-nix-post-build"

if [ -n "${NIX_CONFIG:-}" ]; then
  export NIX_CONFIG="${NIX_CONFIG}
${NIX_EXTRA}"
else
  export NIX_CONFIG="$NIX_EXTRA"
fi

exec "$@"
