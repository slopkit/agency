#!/usr/bin/env bash
# Agency on Pile for real: scripts/pile-install.sh puts it into the Organisation
# of a local Pile, and one Thread goes from a request to landed code, with every
# agent in its own image `agency-pile-<role>` on a local Rig. The model is played by
# scripts/test-pile.ts, so it costs nothing and says nothing about the prompts'
# quality: it proves that the workflow, the image, its tools and Pile fit.
#
# Usage: scripts/test-pile.sh <checkout of pile> <checkout of rig>
#
# Needs cargo, nix, node and bubblewrap. Not in CI: Rig makes sandboxes of its
# own, and both servers are built from source.
set -euo pipefail

[ -n "${2:-}" ] || { sed -n '2,12s/^# \{0,1\}//p' "$0" >&2; exit 2; }
pile="$(cd "$1" && pwd)" rig="$(cd "$2" && pwd)"
cd "$(dirname "$0")/.."
export DO_NOT_TRACK=1

work="$(mktemp -d)"
stop() {
  # Rig's packages may not be written, and so not deleted either.
  chmod -R u+rwx "$work"
  rm -rf "$work"
}
trap stop EXIT

(cd "$pile" && cargo build --quiet -p pile)
(cd "$rig" && cargo build --quiet --manifest-path runtime-rs/Cargo.toml -p rig-runtime && cargo build --quiet --manifest-path rig-cli/Cargo.toml)
# With a build directory of the caller's own, all three are in it.
export PILE_BIN="${CARGO_TARGET_DIR:-$pile/target}/debug/pile"
export RIG_BIN="${CARGO_TARGET_DIR:-$rig/rig-cli/target}/debug/rig"
export RIG_RUNTIME_BIN="${CARGO_TARGET_DIR:-$rig/runtime-rs/target}/debug/rig-runtime"
# One file for each image.
export RIG_AGENTS="$work/images"
mkdir "$RIG_AGENTS"

# The images as they are, with the played model in the place of DeepSeek.
mkdir "$work/agency"
git ls-files -z --cached --others --exclude-standard | tar --null -T - -c | tar -x -C "$work/agency"
image="$work/agency/agents/pile-role.nix"
sed -i '/^ *layers\.deepseek$/d; s|^  agent = {$|  agent = {\
    models = {\
      default = "played/one";\
      providers.played = {\
        name = "Played";\
        kind = "openai-compatible";\
        baseURL = "http://127.0.0.1:47118/v1";\
        models.one.name = "One";\
      };\
    };|' "$image"
grep -q played/one "$image"
git -C "$work/agency" init -q
git -C "$work/agency" add -A
for role in planner developer reviewer tester documenter; do
  (cd "$work/agency" && RIG_DATA_DIR="$work/data" "$RIG_BIN" agent export "agency-pile-$role" -o "$RIG_AGENTS/agency-pile-$role.rig")
done

"$pile/scripts/with-postgres.sh" node scripts/test-pile.ts
