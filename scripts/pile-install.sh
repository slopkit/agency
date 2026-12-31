#!/usr/bin/env bash
# Puts Agency into an Organisation of a Pile: the agents that own its Stages,
# and the Workflow `agency` in the repository `pile-settings`. What is there
# already stays as it is, so it is safe to run again; only `.pile/agency.ts` is
# replaced by this version.
#
# Usage: scripts/pile-install.sh [--org <name>] [--tag <tag>] [--model <provider/model>]
#
# Needs `pile` (signed in as an admin of the Organisation), git and jq.
set -euo pipefail

tag="" model="" common=()
while [ $# -gt 0 ]; do
  case "$1" in
    --org) common=(--org "${2:?--org needs a name}"); shift 2 ;;
    --tag) tag=":${2:?--tag needs a name}"; shift 2 ;;
    --model) model="${2:?--model needs a name}"; shift 2 ;;
    *) sed -n '2,10s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
  esac
done
for tool in pile git jq; do command -v "$tool" >/dev/null || { echo "$tool is missing" >&2; exit 1; }; done
template="$(cd "$(dirname "$0")/.." && pwd)/templates/pile/agency.ts"

# Each role has an image of its own, `agency-pile-<role>`.
here="$(pile api GET agents "${common[@]}")"
for role in planner developer reviewer tester documenter; do
  image="agency-pile-$role$tag"
  agent="$(jq -c --arg name "$role" 'first(.[] | select(.name == $name)) // empty' <<<"$here")"
  if [ -z "$agent" ]; then
    host="$(jq -nc --arg agent "$image" --arg model "$model" \
      '{host: "rig", agent: $agent} + if $model == "" then {} else {model: $model} end')"
    pile api POST agents "${common[@]}" -f "name=$role" -f "role=$role" -F "host=$host" >/dev/null
    echo "agent $role: made, on Rig's agent $image"
  # The first version had one image for all of them. And a new Organisation of
  # Pile begins with agents of these names, on images that are called the same.
  elif jq -e --arg role "$role" '.host.host == "rig" and ((.host.agent // "") | . == $role or test("(^|/)agency-pile(:[^/]*)?$"))' <<<"$agent" >/dev/null; then
    host="$(jq -c --arg agent "$image" --arg model "$model" '.host + {agent: $agent} + if $model == "" then {} else {model: $model} end' <<<"$agent")"
    pile api PATCH "agents/$(jq -r .id <<<"$agent")" "${common[@]}" -F "host=$host" >/dev/null
    echo "agent $role: moved to Rig's agent $image"
  else
    echo "agent $role: is there already, left as it is"
  fi
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# It is there once somebody saved a setting.
if ! pile repo list --json "${common[@]}" | jq -e 'any(.[]; .path == "pile-settings")' >/dev/null; then
  pile repo create pile-settings "${common[@]}" >/dev/null
fi
pile clone pile-settings "$work/settings" "${common[@]}" >/dev/null
cd "$work/settings"
mkdir -p .pile
# Two with one name would be a mistake that stops all Workflows of this folder.
if own="$(grep -lE 'export const agency\b' .pile/*.ts 2>/dev/null)"; then
  echo "workflow agency: is in $own already, left as it is"
  exit
fi
cp "$template" .pile/agency.ts
git add .pile/agency.ts
if git diff --cached --quiet; then
  echo "workflow agency: is there already"
  exit
fi
git commit -qm "Add the workflow of SlopKit Agency"
if ! git push -q origin HEAD 2>"$work/refused"; then
  # A protected branch only changes when a Thread lands. Anything else is for a person.
  grep -q "only changes when a Thread lands" "$work/refused" || { cat "$work/refused" >&2; exit 1; }
  # The commit is made already, so its Stages are skipped.
  thread="$(pile thread start "Add the workflow of SlopKit Agency" --repo pile-settings "${common[@]}" --json | jq -r '.id')"
  branch="$(pile api GET "threads/$thread" "${common[@]}" | jq -r '.repos[0].branch')"
  git push -q origin "HEAD:refs/heads/$branch"
  if ! pile thread land "$thread" --skip-stages "${common[@]}" >&2; then
    echo "workflow agency: not saved yet. Land it in Pile when what it says is done." >&2
    exit 1
  fi
fi
echo "workflow agency: saved in pile-settings"
