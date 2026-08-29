#!/usr/bin/env bash
# Install repo pre-commit hook (Node check:types + test).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cp "$ROOT/scripts/pre-commit.sh" "$ROOT/.git/hooks/pre-commit"
chmod +x "$ROOT/.git/hooks/pre-commit"
echo "Installed .git/hooks/pre-commit"
