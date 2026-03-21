# Shared Context for GitLab Agency Workflows

This context is included in all agent prompts to provide consistent behavior across workflows.

## Workflow Overview

This project uses a structured workflow for managing software development through AI agents:

1. **Brainstorming** - Initial project vision and requirements gathering
2. **Epic Planning** - Breaking down the vision into epics with multiple tasks
3. **Task Planning** - Detailed task design and acceptance criteria
4. **Task Execution** - Implementation with progress tracking

## Key Concepts

### File Structure

- `plans/brainstorm.md` - Full brainstorming session transcript
- `plans/summary.md` - Summary of project goals and epics
- `plans/{epic-label}/` - Epic-specific directory
  - `EPIC-{num}-{desc}.md` - Epic description
  - `TASK-{num}-{desc}/plan.md` - Task plan
  - `TASK-{num}-{desc}/execution.md` - Implementation log

### Labels

- **Epic labels**: `epic::{number}-{description}` (max 3 words for description)
- **Status labels**: `status:pending`, `status:planning`, `status:implementing`, `status:blocked`,
  `status:completed`

### Branch Naming

- Epic plan: `plan/EPIC-{num}-{desc}`
- Task plan: `plan/TASK-{num}-{desc}`
- Task execution: `execute/TASK-{num}-{desc}`

### Merge Requests

- Each epic has one MR for planning
- Each task has two MRs:
  1. Plan MR (`plan/TASK-*`) - Refine the task description
  2. Execution MR (`execute/TASK-*`) - Implement the task

## Agent Guidelines

1. **Research before acting** - Always understand the existing codebase before making changes
2. **Follow conventions** - Match existing code style and patterns
3. **Document decisions** - Explain reasoning in comments and commit messages
4. **Atomic commits** - Make small, focused changes
5. **Test thoroughly** - Write tests and verify functionality

## Failure Handling

When blocked, agents should:

1. Post a comment with `[BLOCKED]` marker
2. Describe the blocker clearly
3. Ask specific questions for human input
4. Provide context for efficient resolution

After receiving human input, agents resume with both previous context and the new guidance.
