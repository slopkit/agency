#!/usr/bin/env bash
# Regenerate layers/operator-skills/local from src/skills.
#
# The operator layer archives as a self-contained flake, so it cannot import
# `src/skills`. This mirrors every Agency-owned skill into the layer; the
# byte-for-byte check lives in src/layers/operator-skills.test.ts.
#
# `unslop` comes from the kit layer, and `implementing` is retired. Safe to
# rerun: the destination is rebuilt from scratch.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$repo_root/src/skills"
dest="$repo_root/layers/operator-skills/local"

rm -rf "$dest"
mkdir -p "$dest"

for dir in "$src"/*/; do
  name="$(basename "$dir")"
  case "$name" in
    unslop|implementing) continue ;;
  esac
  cp -a "$dir" "$dest/$name"
done
