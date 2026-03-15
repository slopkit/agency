# CI Status Checks

## Wait for CI Pipeline

After pushing changes, use the `scripts/wait-ci.sh` script to wait for the current commit's CI pipeline to complete and view the full logs:

```bash
./scripts/wait-ci.sh
```

This script:
1. Gets the current commit SHA
2. Waits for the pipeline to be created (up to 60 seconds)
3. Polls for pipeline completion
4. Outputs the full log of each job when finished
5. Exits immediately after the pipeline completes

Exit codes:
- `0` - Pipeline succeeded
- `1` - Pipeline failed or was canceled

## Manual CI Status Check

Use `glab ci list --per-page 5` to list recent pipelines.

Use `GLAB_NO_PROMPT=1 glab ci status --live` to monitor CI pipeline status in real-time.

## GitLab Instance Configuration
```bash
GITLAB_HOST=gitlab.techtailors.net
```

## Integration Tests

The integration test uses `GITLAB_GROUP_ACCESS_TOKEN` CI variable. This token must be configured in GitLab CI/CD settings with sufficient permissions to:
- Create projects in the `dev-agency-sandbox` group
- Create branches and merge requests
- Push code to repositories