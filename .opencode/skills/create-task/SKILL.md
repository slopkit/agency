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
2. Creating a properly named planning branch (`plan/TASK-XXX-slug`)
3. Creating a plan file with frontmatter and detailed description
4. Creating a merge request with appropriate labels

## When to use me

Use this skill when you want to start working on a new feature or task and need to set up the planning workflow.

## How I work

### Step 1: Gather Requirements

I will ask you the following questions:

1. **What is the task?** - Describe what you want to build or change
2. **What is the scope?** - Is this a bug fix, feature, enhancement, or refactor?
3. **Any dependencies?** - Does this depend on other tasks or epics?
4. **Acceptance criteria?** - What defines "done" for this task?

### Step 2: Generate Task ID

I will generate a task ID by:

1. **Get the latest MR IID** using the GitLab API:
   ```bash
   glab api projects/:id/merge_requests?state=all&order_by=created_at&sort=desc&per_page=1
   ```
   Or use `glab mr list --per-page 1` to see the latest MR.

2. **Extract the IID** from the response (the `iid` field, not `id`)

3. **Add 1** to get the next task number

4. **Format as** `TASK-XXX` where XXX is the padded number (e.g., `TASK-001`, `TASK-042`)

Example:
- Latest MR has `iid: 5`
- Next task ID: `TASK-006`

### Step 3: Create Branch

I will create a planning branch with the naming convention:
```
plan/TASK-XXX-slug
```

Where `slug` is a URL-safe version of the task title (lowercase, hyphens, no special characters).

### Step 4: Create Plan File

I will create a plan file at:
```
plans/epic::XXX-slug/TASK-XXX-slug/plan.md
```

The plan file will have this frontmatter:
```yaml
---
id: TASK-XXX
title: Task Title
epic: epic::XXX-slug
status: planning
depends_on: []
---
```

### Step 5: Create Merge Request

I will create a merge request with:
- Title: `TASK-XXX: Task Title`
- Description: Task description and acceptance criteria
- Labels: `epic::XXX-slug`, `status::planning`
- Target branch: `main`

## Example Usage

User: "I want to add user authentication"

I will ask:
1. What authentication method? (OAuth, email/password, magic link?)
2. Should it support social login providers?
3. Do you need password reset functionality?
4. Any specific security requirements?

After gathering answers, I will:
1. Generate task ID: `TASK-001-user-auth`
2. Create branch: `plan/TASK-001-user-auth`
3. Create plan file with detailed implementation plan
4. Create MR for review

## Important Notes

- Always ask clarifying questions before creating anything
- Ensure the epic label exists or will be created
- The plan should be detailed enough for another developer to implement
- Include acceptance criteria that can be verified
