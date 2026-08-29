# CI Status Checks

## Wait for CI Pipeline

After pushing changes, use the `scripts/wait-ci.sh` script to wait for the current commit's CI
pipeline to complete and view the full logs:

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

The integration test uses `GITLAB_GROUP_ACCESS_TOKEN` CI variable. This token must be configured in
GitLab CI/CD settings with sufficient permissions to:

- Create projects in the `dev-agency` group
- Create branches and merge requests
- Push code to repositories

---

# Workflow Architecture

## Overview

The GitLab Agency uses a multi-stage workflow to transform epic ideas into implemented features:

```
Epic Creation -> Epic Planning -> Epic Merge -> Task Creation -> Task Planning -> Task Execution
```

## Detailed Workflow Stages

### 1. Epic Creation

- User creates an epic branch: `plan/EPIC-XXX-slug`
- User creates an epic MR with the epic description
- The epic description outlines the overall goal and high-level requirements
- Labels: `epic::XXX-slug`

### 2. Epic Planning (Agent Runs)

- When the epic MR is created/updated, the `epic-create` CI job runs
- The agent analyzes the epic description and generates an **epic plan file**
- The epic plan file contains:
  - Task breakdown (list of tasks with IDs like `TASK-001-slug`)
  - Dependencies between tasks
  - High-level descriptions for each task
- The agent does NOT create branches or MRs - it only writes the plan
- The plan is committed to the epic branch

### 3. Epic Merge

- User reviews and merges the epic MR
- The `epic-merge` CI job runs on the main branch
- The job reads the epic plan file and extracts the task list
- For each task in the plan, CI creates:
  - A planning branch: `plan/TASK-XXX-slug`
  - A planning MR with `status::planning` label
- This is done by CI, not by the agent

### 4. Task Planning

- Each planning MR triggers the `task-plan` CI job
- The agent analyzes the task and generates a detailed **task plan file**
- The task plan file contains:
  - Detailed description
  - Acceptance criteria
  - Implementation notes
  - File modifications needed
- The agent does NOT create branches or MRs
- User reviews and merges the planning MR

### 5. Task Execution

- When the planning MR is merged, CI creates:
  - An execution branch: `execute/TASK-XXX-slug`
  - An execution MR with `status::implementing` label
- The `task-exec` CI job runs on the execution MR
- The agent implements the task according to the plan
- Changes are committed to the execution branch
- User reviews and merges the execution MR
- Label changes to `status::completed`

## Branch Naming Conventions

| Branch Type    | Pattern                 | Example                       |
| -------------- | ----------------------- | ----------------------------- |
| Epic planning  | `plan/EPIC-XXX-slug`    | `plan/EPIC-001-user-auth`     |
| Task planning  | `plan/TASK-XXX-slug`    | `plan/TASK-001-create-api`    |
| Task execution | `execute/TASK-XXX-slug` | `execute/TASK-001-create-api` |

## Label Conventions

| Label                  | Purpose                                 |
| ---------------------- | --------------------------------------- |
| `epic::XXX-slug`       | Identifies which epic a task belongs to |
| `status::pending`      | Waiting for planning                    |
| `status::planning`     | Currently being planned                 |
| `status::implementing` | Currently being implemented             |
| `status::completed`    | Task completed successfully             |

## Key Scripts

| Script                   | Purpose                                              |
| ------------------------ | ---------------------------------------------------- |
| `scripts/epic-create.ts` | Runs agent to generate epic plan with task breakdown |
| `scripts/epic-merge.ts`  | Reads epic plan and creates task branches/MRs via CI |
| `scripts/task-plan.ts`   | Runs agent to generate detailed task plan            |
| `scripts/task-exec.ts`   | Runs agent to implement the task                     |

## Learned User Preferences

- Prefer agency-owned complexity: this repo publishes the CI template/component; child projects `include:` it and override locally
- Prefer Flue (Node) for agents in GitLab CI over bespoke OpenCode/Handlebars templating and running
- Agent model: hardcoded default `deepseek/deepseek-v4-flash`, then `FLUE_MODEL` / `.slopkit/config.ts`, then optional per-agent override
- Prefer hybrid sync: filesystem plans and GitLab issues/MRs (including conversation threads) stay in sync both ways; document the workflow in AGENTS.md
- Prefer sync via both CI (push/MR) and webhooks (near-real-time note/description updates)
- Prefer a single `.slopkit/` tree for all agentic project files (plans, issue/MR mirrors, agents, skills, AGENTS.md, config.ts), not scattered `plans/` / `src/agents` / `.agents` / root paths

## Learned Workspace Facts

- Direction: migrate runtime to Node + Flue; agents use `local()` on the CI job checkout (no clone server)
- This project is migrating under the SlopKit umbrella/org; child customization root is `.slopkit/`
- Redesign the agentic workflow around Flue primitives (skills/tools/AGENTS.md); plans/labels/MR shapes may change rather than a straight OpenCode port
- Local Node 26 comes from devenv (`devenv.nix` / `devenv shell`)
