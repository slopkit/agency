---
name: wait-for-ci
description: Use when you have pushed to slopkit/agency and need the pipeline's verdict, when a job on an MR or on main went red and you need its log, or when you want the recent pipelines of the branch.
---

# Waiting on agency CI

The forge is `gitlab.techtailors.net`; export `GITLAB_HOST=gitlab.techtailors.net` for `glab`.

## Wait for the pushed commit

```bash
./scripts/wait-ci.sh
```

It finds the pipeline for `HEAD` (waits up to 60 s for it to appear), polls until it is `success`,
`failed`, `canceled` or `skipped`, then writes every job's trace to `/tmp/ci-logs-<pipeline>/<job>.log`
and prints a summary table. Read the failed jobs' files it names; do not re-fetch traces by hand.

It exits 1 only when the pipeline `failed` (or no pipeline was found). A `canceled` or `skipped`
pipeline exits 0, so read the printed status line, not just the exit code.

## Look around

```bash
glab ci list --per-page 5                 # recent pipelines
GLAB_NO_PROMPT=1 glab ci status --live    # follow the current branch's pipeline
```

## Before you call a red job understood

- Manual jobs on `main` (`kit:ensure-*`, `npm-publish`) are `allow_failure: true`: a green pipeline
  can hide a failed reconcile, so read that job's log.
- `docs/maintenance-checks.md` explains the scheduled jobs and the readiness gate (`deploy`, `wait`,
  `publish-agents`); its section titles name the symptom, so search it for the line you see.
