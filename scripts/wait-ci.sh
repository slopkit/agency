#!/usr/bin/env bash
set -e

# Get current commit SHA
COMMIT_SHA=$(git rev-parse HEAD)
GITLAB_HOST="${GITLAB_HOST:-gitlab.techtailors.net}"

echo "Waiting for CI pipeline for commit: $COMMIT_SHA"

# Get project path from git remote
REMOTE_URL=$(git remote get-url origin 2>/dev/null || echo "")
if [ -z "$REMOTE_URL" ]; then
  echo "ERROR: No git remote 'origin' found"
  exit 1
fi

# Extract project path from remote URL (handles both https and ssh formats)
# https://gitlab.techtailors.net/group/project.git -> group%2Fproject
# git@gitlab.techtailors.net:group/project.git -> group%2Fproject
if [[ "$REMOTE_URL" == https://* ]]; then
  PROJECT_PATH=$(echo "$REMOTE_URL" | sed 's|https://[^/]*/||' | sed 's|\.git$||')
elif [[ "$REMOTE_URL" == git@* ]]; then
  PROJECT_PATH=$(echo "$REMOTE_URL" | sed 's|git@[^:]*:||' | sed 's|\.git$||')
else
  echo "ERROR: Unable to parse remote URL: $REMOTE_URL"
  exit 1
fi
PROJECT_ENCODED=$(echo "$PROJECT_PATH" | sed 's|/|%2F|g')

# Wait for pipeline to be created (poll every 2 seconds, max 30 tries)
PIPELINE_ID=""
for i in $(seq 1 30); do
  PIPELINE_ID=$(glab api "projects/$PROJECT_ENCODED/pipelines?sha=$COMMIT_SHA" 2>/dev/null | jq -r '.[0].id // empty' 2>/dev/null)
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

# Wait for pipeline to complete
PREV_STATUS=""
while true; do
  STATUS=$(glab api "projects/$PROJECT_ENCODED/pipelines/$PIPELINE_ID" 2>/dev/null | jq -r '.status')
  
  if [ "$STATUS" != "$PREV_STATUS" ]; then
    echo "Pipeline status: $STATUS"
    PREV_STATUS="$STATUS"
  fi
  
  case "$STATUS" in
    success|failed|canceled|skipped)
      break
      ;;
  esac
  
  sleep 5
done

echo ""
echo "========================================"
echo "Pipeline finished with status: $STATUS"
echo "========================================"
echo ""

# Get all jobs and their logs
JOB_IDS=$(glab api "projects/$PROJECT_ENCODED/pipelines/$PIPELINE_ID/jobs" 2>/dev/null | jq -r '.[] | "\(.id)\t\(.name)\t\(.status)"')

while IFS=$'\t' read -r job_id job_name job_status; do
  [ -z "$job_id" ] && continue
  echo ""
  echo "======== JOB: $job_name ($job_status) ========"
  glab api "projects/$PROJECT_ENCODED/jobs/$job_id/trace" 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g' | tail -500
  echo ""
done <<< "$JOB_IDS"

# Exit with error code if pipeline failed
if [ "$STATUS" = "failed" ]; then
  exit 1
fi

exit 0