#!/usr/bin/env bash
# Pre-commit for @slopkit/agency (Node 26)
set -euo pipefail

echo "Running pre-commit checks..."

if ! command -v node >/dev/null; then
  echo "node not found; enter devenv shell first"
  exit 1
fi

npm run check:types
npm run lint
npm test

echo "Pre-commit checks passed!"
