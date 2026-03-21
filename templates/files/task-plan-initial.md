---
id: { { TASK_ID } }
title: '{{TASK_TITLE}}'
epic: { { EPIC_LABEL } }
status: planning
depends_on: [{ { TASK_DEPENDS_ON } }]
created: { { CREATED_DATE } }
---

# Task: {{TASK_TITLE}}

## Epic

[Epic: {{EPIC_LABEL}}](../{{EPIC_FILENAME}})

## Description

{{TASK_DESCRIPTION}}

## Acceptance Criteria

{{#each ACCEPTANCE_CRITERIA}}

- [ ] {{this}} {{/each}}

## Implementation Notes

{{IMPLEMENTATION_NOTES}}

---

_This task was created from merge request: {{MR_LINK}}_
