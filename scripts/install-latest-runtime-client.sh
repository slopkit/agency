#!/usr/bin/env bash
# Replace the lockfile pin with whatever @slopkit/runtime-client is latest today.
set -euo pipefail
echo "install @slopkit/runtime-client@latest"
npm install --no-save @slopkit/runtime-client@latest
# The gate: the install above must satisfy the range package.json declares. A new
# 0.x minor is a contract revision, so a published `latest` outside the range
# fails here — name that, because npm's own `ELSPROBLEMS` reads as a broken
# install and cost a night once.
if ! npm ls @slopkit/runtime-client --depth=0; then
  echo "ERROR: the published @slopkit/runtime-client is outside the range" >&2
  echo "       package.json declares. A 0.x minor is a contract revision:" >&2
  echo "       bump package.json and package-lock.json in the same change." >&2
  exit 1
fi
