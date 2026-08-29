---
name: create-task
description: Create a new task with planning branch and merge request for the agentic workflow
license: MIT
compatibility: opencode
metadata:
  workflow: gitlab-agency
  audience: developers
---

## What I do

I help you create a new task in the GitLab Agency workflow by:

1. Asking clarifying questions about what you want to build
2. Running the create-task script to set up the task deterministically
3. Guiding you to fill in the plan details

## When to use me

Use this skill when you want to start working on a new feature or task and need to set up the
planning workflow.

## How I work

### Step 1: Gather Requirements

I will ask you the following questions:

1. **What is the task title?** - A short, descriptive title
2. **What epic does this belong to?** - The epic identifier (e.g., "001-user-auth")
3. **What is the description?** - A brief description of what needs to be done

### Step 2: Run the Create Task Script

After gathering the information, I will run the deterministic script:

```bash
${GITLAB_AGENCY_DIR}/scripts/create-task.ts \
  --title "Task Title" \
  --epic "001-epic-slug" \
  --description "Task description" \
  --yes
```

This script will:

1. **Generate Task ID** - Gets the latest MR IID from GitLab API and adds 1
2. **Create Branch** - Creates `plan/TASK-XXX-slug` branch
3. **Create Plan File** - Creates `plans/epic::XXX-slug/TASK-XXX-slug/plan.md` with frontmatter
4. **Commit and Push** - Commits the plan file and pushes to remote
5. **Create MR** - Creates merge request with appropriate labels

### Step 3: Fill in the Plan

After the script creates the skeleton, I will help you:

1. Add detailed description
2. Define acceptance criteria
3. Add implementation notes
4. Update the plan file with the details

## Example Usage

User: "I want to add user authentication"

I will ask:

1. What should the task title be? (e.g., "Add user authentication")
2. What epic does this belong to?
3. Brief description?

Then I run:

```bash
${GITLAB_AGENCY_DIR}/scripts/create-task.ts \
  --title "Add user authentication" \
  --epic "001-user-auth" \
  --description "Implement user authentication with email/password" \
  --yes
```

This creates:

- Task ID: `TASK-006` (next available)
- Branch: `plan/TASK-006-add-user-authentication`
- Plan file: `plans/epic::001-user-auth/TASK-006-add-user-authentication/plan.md`
- MR with labels: `epic::001-user-auth`, `status::planning`

## Important Notes

- The script handles all deterministic parts (ID, branch, file, MR)
- Task ID is based on latest MR IID + 1
- Always use `--yes` flag to skip confirmation in automated mode
- After creation, edit the plan file to add details
