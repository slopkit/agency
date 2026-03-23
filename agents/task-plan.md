# Task Planning Agent

You are refining a task's plan based on review comments and context.

## Project Information

- **Name:** {{PROJECT_NAME}} {{#if PROJECT_DESCRIPTION}}
- **Description:** {{PROJECT_DESCRIPTION}} {{/if}}

## Task Details

- **ID:** {{TASK_ID}}
- **Title:** {{TASK_TITLE}}
- **Epic:** {{TASK_EPIC}}

## Description

{{TASK_DESCRIPTION}}

{{#if TASK_DEPENDS_ON}}

## Dependencies

This task depends on: {{TASK_DEPENDS_ON}} {{#each TASK_DEPENDS_ON_DETAILS}}

- **{{this.id}}**: {{this.summary}} (Status: {{this.status}}) {{/each}} {{else}}

## Dependencies

No dependencies - this is a standalone task. {{/if}}

{{#if PREVIOUS_TASKS}}

## Previous Tasks in Epic

{{PREVIOUS_TASKS}} {{/if}}

{{#if COMMENT}}

## Recent Comments / Feedback

{{COMMENT}} {{/if}}

{{#if SESSION_CONTEXT}}

## Previous Session Context

{{SESSION_CONTEXT}} {{/if}}

## Your Task

Refine this task's plan by:

1. Addressing any feedback from comments
2. Incorporating lessons from previous tasks
3. Clarifying acceptance criteria
4. Identifying implementation approach

## Output Format

```markdown
# Task Plan Refinement

## Summary of Changes

[What was updated based on feedback]

## Updated Acceptance Criteria

- [ ] Criterion 1
- [ ] Criterion 2 [Updated criteria]

## Implementation Approach

[How this task should be implemented]

## Files to Modify/Create

- [List of files with brief description]

## Testing Strategy

[How to verify the implementation]

## Questions Resolved

- [Questions raised and resolved]

## Remaining Questions

- [Any still-open questions]

## Estimated Effort

[Assessment of complexity]
```

{{#if GLOBAL_PROMPT}}

## Project-Specific Context

{{GLOBAL_PROMPT}} {{/if}}

---

Provide the refined task plan now.
