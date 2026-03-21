---
id: { { EPIC_ID } }
title: '{{EPIC_TITLE}}'
label: { { EPIC_LABEL } }
status: planning
depends_on: [{ { EPIC_DEPENDS_ON } }]
tasks: [{ { EPIC_TASKS } }]
created: { { CREATED_DATE } }
---

# Epic: {{EPIC_TITLE}}

## Description

{{EPIC_DESCRIPTION}}

## Tasks

{{#each EPIC_TASK_LIST}}

- [ ] {{this}} {{/each}}

## References

- [Epic Link](./{{EPIC_FILENAME}})

---

_This epic was created from merge request: {{MR_LINK}}_
