#!/usr/bin/env bash
# Copy the CE view overlay into running gitlab-webservice pods and recycle
# Puma workers so Rails loads the new partials. No image build. Lost on
# pod restart — use kit-overlay-configmap.sh + helm-values.yaml for that.
set -euo pipefail

namespace="${KIT_OVERLAY_NAMESPACE:-gitlab}"
selector="${KIT_OVERLAY_SELECTOR:-app=webservice}"
container="${KIT_OVERLAY_CONTAINER:-webservice}"
views_dest="/srv/gitlab/app/views"

usage() {
  cat <<'EOF'
Usage: kit-overlay-live.sh [-n NAMESPACE] [-l SELECTOR]

Copy gitlab-overlay/overlay/app/views into every Running webservice pod,
then SIGTERM Puma cluster workers so they respawn and drop the missing-
partial cache.

  -n NAMESPACE   Kubernetes namespace (default: gitlab)
  -l SELECTOR    Pod label selector (default: app=webservice)
  -h             Show this help

Environment: KIT_OVERLAY_NAMESPACE, KIT_OVERLAY_SELECTOR, KIT_OVERLAY_CONTAINER
EOF
}

while getopts ':n:l:h' opt; do
  case "$opt" in
    n) namespace="$OPTARG" ;;
    l) selector="$OPTARG" ;;
    h) usage; exit 0 ;;
    :) echo "error: -$OPTARG requires an argument" >&2; usage >&2; exit 1 ;;
    *) usage >&2; exit 1 ;;
  esac
done

root="$(cd "$(dirname "$0")/.." && pwd)"
views_src="$root/gitlab-overlay/overlay/app/views"

if [[ ! -d "$views_src" ]]; then
  echo "error: overlay views not found: $views_src" >&2
  exit 1
fi

mapfile -t pods < <(
  kubectl get pods -n "$namespace" -l "$selector" \
    --field-selector=status.phase=Running \
    -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}'
)

if [[ ${#pods[@]} -eq 0 || -z "${pods[0]:-}" ]]; then
  echo "error: no Running pods in $namespace matching $selector" >&2
  exit 1
fi

inject() {
  local pod="$1"
  echo "copying overlay → $namespace/$pod ($container):$views_dest"
  tar -C "$views_src" -cf - . \
    | kubectl exec -i -n "$namespace" -c "$container" "$pod" -- \
      tar -C "$views_dest" -xf -
  echo "recycling Puma workers on $pod"
  kubectl exec -n "$namespace" -c "$container" "$pod" -- sh -c '
    pids=$(pgrep -f "puma: cluster worker" || true)
    if [ -z "$pids" ]; then
      echo "error: no puma cluster workers found" >&2
      exit 1
    fi
    kill -TERM $pids
  '
}

for pod in "${pods[@]}"; do
  inject "$pod"
done

echo "done. hard-refresh an MR: sidebar Design, tab Agents."
echo "this copy is gone when Kubernetes replaces the pod."
