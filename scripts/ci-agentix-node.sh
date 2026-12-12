#!/usr/bin/env bash
# Print the bin directory of Node 26 for the agentix shell executor, which has
# none on PATH. Prints nothing when node is already available.
#
# The caller puts the result on PATH:
#
#   agentix_node_bin="$(bash scripts/ci-agentix-node.sh)"
#   export PATH="${agentix_node_bin:+$agentix_node_bin:}$PATH"
#
# The build is a command of its own here, not `export PATH="$(nix build …)/bin"`,
# which succeeds even when the build fails and leaves the job to die later as
# `node: command not found`. Run from the checkout root: the Node comes from the
# checkout's flake-locked nixpkgs. Reads no environment variables.
set -euo pipefail

if command -v node >/dev/null 2>&1; then
  exit 0
fi
if ! command -v nix >/dev/null 2>&1; then
  echo "ERROR: node not found and nix unavailable (shell executor needs one of them)" >&2
  exit 1
fi

echo "Loading Node 26 from flake-locked nixpkgs (agentix shell executor)" >&2
if ! out="$(nix build --no-link --print-out-paths --inputs-from . nixpkgs#nodejs_26)"; then
  echo "ERROR: could not build nixpkgs#nodejs_26 from the checkout's flake lock (nix error above)" >&2
  exit 1
fi
printf '%s/bin\n' "$out"
