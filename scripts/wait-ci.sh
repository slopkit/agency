#!/usr/bin/env bash
set -uo pipefail

# Get current commit SHA
COMMIT_SHA=$(git rev-parse HEAD)

# Get project path from git remote
REMOTE_URL=$(git remote get-url origin 2>/dev/null || echo "")
if [ -z "$REMOTE_URL" ]; then
  echo "ERROR: No git remote 'origin' found"
  exit 1
fi

# Extract project path from remote URL. Plain bash: the role image carries no
# `sed` (the tools are pinned in the flake `agency-session-tools` check).
case "$REMOTE_URL" in
  https://*)
    PROJECT_PATH="${REMOTE_URL#https://*/}"
    ;;
  git@*)
    PROJECT_PATH="${REMOTE_URL#*:}"
    ;;
  *)
    echo "ERROR: Unable to parse remote URL: $REMOTE_URL"
    exit 1
    ;;
esac
PROJECT_PATH="${PROJECT_PATH%.git}"
PROJECT_ENCODED="${PROJECT_PATH//\//%2F}"

# `glab` prints a version notice on stdout; drop it before `jq` sees the JSON.
# `|| true` matches `stop-and-archive-test-projects.sh`: grep exits 1 when it
# filters every line, which is not an error (this script has no `set -e`, so
# the status is only for symmetry).
strip_glab_notice() {
  grep -v -e '^A new version of glab' -e '^https://gitlab.com/gitlab-org/cli' || true
}

echo "Waiting for CI pipeline for commit: $COMMIT_SHA"
echo "Project: $PROJECT_PATH"

# Wait for pipeline to be created (poll every 2 seconds, max 30 tries)
PIPELINE_ID=""
for i in $(seq 1 30); do
  PIPELINE_ID=$(glab api "projects/$PROJECT_ENCODED/pipelines?sha=$COMMIT_SHA" 2>/dev/null | strip_glab_notice | jq -r '.[0].id // empty' 2>/dev/null)
  if [ -n "$PIPELINE_ID" ] && [ "$PIPELINE_ID" != "null" ] && [ "$PIPELINE_ID" != "" ]; then
    break
  fi
  echo "Waiting for pipeline to be created... ($i/30)"
  sleep 2
done

if [ -z "$PIPELINE_ID" ] || [ "$PIPELINE_ID" = "null" ] || [ "$PIPELINE_ID" = "" ]; then
  echo "ERROR: No pipeline found for commit $COMMIT_SHA"
  exit 1
fi

echo "Found pipeline: #$PIPELINE_ID"
echo ""

# Wait for pipeline to complete
PREV_STATUS=""
while true; do
  STATUS=$(glab api "projects/$PROJECT_ENCODED/pipelines/$PIPELINE_ID" 2>/dev/null | strip_glab_notice | jq -r '.status')
  
  if [ "$STATUS" != "$PREV_STATUS" ]; then
    echo "Pipeline status: $STATUS"
    PREV_STATUS="$STATUS"
  fi
  
  case "$STATUS" in
    success|failed|canceled|skipped)
      break
      ;;
  esac
  
  sleep 1
done

echo ""
echo "========================================"
echo "Pipeline finished with status: $STATUS"
echo "========================================"
echo ""

# Create temp directory for logs
LOG_DIR="/tmp/ci-logs-$PIPELINE_ID"
mkdir -p "$LOG_DIR"

# Get all jobs and save their logs
JOBS=$(glab api "projects/$PROJECT_ENCODED/pipelines/$PIPELINE_ID/jobs" 2>/dev/null | strip_glab_notice | jq -r '.[] | "\(.id)\t\(.name)\t\(.status)"')

echo "Job Summary:"
echo "----------------------------------------"
printf "%-40s %-12s %s\n" "JOB" "STATUS" "LOG"
echo "----------------------------------------"

while IFS=$'\t' read -r job_id job_name job_status; do
  [ -z "$job_id" ] && continue
  
  LOG_FILE="$LOG_DIR/${job_name}.log"
  
  # Save job log
  glab api "projects/$PROJECT_ENCODED/jobs/$job_id/trace" 2>/dev/null > "$LOG_FILE"
  
  # Determine status icon
  case "$job_status" in
    success) ICON="✓" ;;
    failed) ICON="✗" ;;
    skipped) ICON="○" ;;
    *) ICON="?" ;;
  esac
  
  printf "%-40s %-12s %s\n" "$job_name" "$ICON $job_status" "$LOG_FILE"
done <<< "$JOBS"

echo "----------------------------------------"
echo ""
echo "Logs saved to: $LOG_DIR"
echo ""

# Print summary counts
TOTAL=$(echo "$JOBS" | wc -l)
PASSED=$(echo "$JOBS" | grep -c "success" || echo 0)
FAILED=$(echo "$JOBS" | grep -c "failed" || echo 0)
SKIPPED=$(echo "$JOBS" | grep -c "skipped" || echo 0)

echo "Summary: $TOTAL jobs | $PASSED passed | $FAILED failed | $SKIPPED skipped"
echo ""

# Exit with error if pipeline failed
if [ "$STATUS" = "failed" ]; then
  echo "View failed job logs:"
  echo "$JOBS" | while IFS=$'\t' read -r job_id job_name job_status; do
    if [ "$job_status" = "failed" ]; then
      echo "  cat $LOG_DIR/${job_name}.log"
    fi
  done
  exit 1
fi

exit 0