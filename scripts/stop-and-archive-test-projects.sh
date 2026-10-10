#!/usr/bin/env bash
# Cancel active CI on the agency project and on integration-test projects
# (name prefix test-), then archive the test projects. Uses glab. Archive has
# no glab subcommand (repo archive downloads a tarball), so that step is
# glab api POST /projects/:id/archive.
#
#   ./scripts/stop-and-archive-test-projects.sh [--dry-run]
set -euo pipefail

HOST="${GITLAB_HOST:-gitlab.techtailors.net}"
GROUP="${CLEANUP_GROUP:-slopkit/dev-agency}"
export GITLAB_HOST="$HOST"
export GITLAB_TOKEN="${GITLAB_TOKEN:-${GITLAB_GROUP_ACCESS_TOKEN:-}}"
export GLAB_NO_PROMPT=1

dry_run=false

usage() {
  cat <<'EOF'
Usage: stop-and-archive-test-projects.sh [--dry-run]

Cancel active pipelines on the agency project (AGENCY_PROJECT), then cancel
active pipelines on unarchived test-* projects in CLEANUP_GROUP and archive
those projects.

  --dry-run   Print actions without canceling or archiving
  -h, --help  Show this help

Environment: GITLAB_HOST (default gitlab.techtailors.net),
CLEANUP_GROUP (default slopkit/dev-agency), AGENCY_PROJECT (default origin remote,
else slopkit/agency), GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN
(optional if glab is already logged in).
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) dry_run=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if ! command -v glab >/dev/null; then
  echo "error: glab is required" >&2
  exit 1
fi
if ! command -v jq >/dev/null; then
  echo "error: jq is required" >&2
  exit 1
fi

# `glab` prints a version notice on stdout; drop it before `jq` sees the JSON.
# `|| true` keeps `pipefail` + `set -e` happy: grep exits 1 when it filters
# every line (or the input is empty), which is not an error here.
strip_glab() {
  grep -v -e '^A new version of glab' -e '^https://gitlab.com/gitlab-org/cli' || true
}

glab_api() {
  glab api --hostname "$HOST" "$@" | strip_glab
}

agency_from_git() {
  local url path
  url="$(git remote get-url origin 2>/dev/null || true)"
  [[ -z "$url" ]] && return 1
  if [[ "$url" == https://* ]]; then
    path="${url#https://}"
    path="${path#*/}"
  elif [[ "$url" == git@* ]]; then
    path="${url#*:}"
  else
    return 1
  fi
  path="${path%.git}"
  printf '%s\n' "$path"
}

if [[ -z "${AGENCY_PROJECT:-}" ]]; then
  AGENCY_PROJECT="$(agency_from_git || true)"
fi
AGENCY_PROJECT="${AGENCY_PROJECT:-slopkit/agency}"

# Active pipeline statuses from the GitLab API.
statuses=(
  created
  waiting_for_resource
  preparing
  pending
  running
  scheduled
)

canceled=0
archived=0

# Prints one JSON object per active pipeline: {id, status, ref}
list_active_pipelines() {
  local path="$1"
  local status pipe_page pipes pipe_count
  for status in "${statuses[@]}"; do
    pipe_page=1
    while true; do
      pipes="$(
        glab ci list -R "$path" -s "$status" -p "$pipe_page" -P 100 -F json \
          | strip_glab
      )"
      pipe_count="$(jq 'length' <<<"$pipes")"
      if [[ "$pipe_count" -eq 0 ]]; then
        break
      fi
      jq -c '.[] | {id, status, ref}' <<<"$pipes"
      if [[ "$pipe_count" -lt 100 ]]; then
        break
      fi
      pipe_page=$((pipe_page + 1))
    done
  done
}

# Cancel active pipelines on $1. Skip CI_PIPELINE_ID when this script runs in CI.
cancel_repo_pipelines() {
  local path="$1"
  local pipe pid pstatus ref skip="${CI_PIPELINE_ID:-}"
  local -a pipeline_ids=()

  echo
  echo "${path}"

  while IFS= read -r pipe; do
    [[ -z "$pipe" ]] && continue
    pipeline_ids+=("$pipe")
  done < <(list_active_pipelines "$path")

  if [[ ${#pipeline_ids[@]} -eq 0 ]]; then
    echo "  no active pipelines"
    return 0
  fi

  for pipe in "${pipeline_ids[@]}"; do
    pid="$(jq -r '.id' <<<"$pipe")"
    pstatus="$(jq -r '.status' <<<"$pipe")"
    ref="$(jq -r '.ref' <<<"$pipe")"
    if [[ -n "$skip" && "$pid" == "$skip" ]]; then
      echo "  skip current pipeline #${pid} (${pstatus} @ ${ref})"
      continue
    fi
    echo "  cancel pipeline #${pid} (${pstatus} @ ${ref})"
    if [[ "$dry_run" == true ]]; then
      continue
    fi
    if glab ci cancel pipeline "$pid" -R "$path" >/dev/null; then
      echo "    → canceled"
      canceled=$((canceled + 1))
    else
      echo "    → failed"
    fi
  done
}

echo "Stop agency CI + archive test-* in ${GROUP} (dry-run=${dry_run})"
echo "Agency project: ${AGENCY_PROJECT}"

cancel_repo_pipelines "$AGENCY_PROJECT"

# Filter each page for test-* as we go. Do not merge pages with --argjson:
# a large group listing exceeds ARG_MAX ("Argument list too long").
targets_file="$(mktemp)"
trap 'rm -f "$targets_file"' EXIT
page=1
while true; do
  batch="$(
    glab repo list -g "$GROUP" -G --archived=false -p "$page" -P 100 -F json \
      | strip_glab
  )"
  count="$(jq 'length' <<<"$batch")"
  if [[ "$count" -eq 0 ]]; then
    break
  fi
  jq -c '.[] | select(.name | startswith("test-"))' <<<"$batch" >>"$targets_file"
  if [[ "$count" -lt 100 ]]; then
    break
  fi
  page=$((page + 1))
done

mapfile -t targets <"$targets_file"

echo
echo "Found ${#targets[@]} active test-* project(s)"

for project in "${targets[@]+"${targets[@]}"}"; do
  id="$(jq -r '.id' <<<"$project")"
  path="$(jq -r '.path_with_namespace // .pathWithNamespace' <<<"$project")"
  cancel_repo_pipelines "$path"

  echo "  archive"
  if [[ "$dry_run" != true ]]; then
    if glab_api --method POST --silent "projects/${id}/archive"; then
      echo "    → archived"
      archived=$((archived + 1))
    else
      echo "    → failed"
    fi
  fi
done

echo
echo "Done. canceled_pipelines=${canceled} archived=${archived} dry-run=${dry_run}"
