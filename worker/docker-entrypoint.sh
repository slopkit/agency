#!/bin/sh
set -eu

if [ -n "${CACHIX_AUTH_TOKEN:-}" ] && [ -n "${CACHIX_CACHE:-}" ]; then
  cachix authtoken "$CACHIX_AUTH_TOKEN" >/dev/null 2>&1 || true
  cachix use "$CACHIX_CACHE" >/dev/null 2>&1 || true
elif [ -n "${CACHIX_AUTH_TOKEN:-}" ]; then
  cachix authtoken "$CACHIX_AUTH_TOKEN" >/dev/null 2>&1 || true
fi

exec "$@"
