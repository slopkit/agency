# Agents Directory (Optional)

Project-specific agent prompt overrides.

Any `.md` file placed here will override the corresponding prompt from the gitlab-agency repository:

- `brainstorm.md` - Override default brainstorming prompt
- `epic-plan.md` - Override epic planning prompt
- `task-plan.md` - Override task planning prompt
- `task-exec.md` - Override task execution prompt
- `shared/context.md` - Override shared context

## Example

To customize the task execution prompt:

```markdown
<!-- agents/task-exec.md -->

# Task Execution

You are implementing task: {{TASK_ID}}

## Project Context

{{GLOBAL_PROMPT}}

## Previous Task Results

{{PREVIOUS_TASKS}}

## Current Task

{{TASK_DESCRIPTION}}

## Instructions

[Your custom instructions here...]
```
