#!/usr/bin/env bash
# Replace the lockfile pin with whatever @slopkit/runtime-client is latest today.
set -euo pipefail
echo "install @slopkit/runtime-client@latest"
npm install --no-save @slopkit/runtime-client@latest
npm ls @slopkit/runtime-client --depth=0
