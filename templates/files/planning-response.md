---
id: {{TASK_ID}}
title: '{{TASK_TITLE}}'
epic: {{EPIC_LABEL}}
status: planning
depends_on: [{{#each TASK_DEPENDS_ON}}{{this}}, {{/each}}]
created: {{CREATED_DATE}}
---

# Task: {{TASK_TITLE}}

## Epic

[Epic: {{EPIC_SLUG}}](../{{EPIC_FILENAME}})

## Original Description

{{TASK_DESCRIPTION}}

---

## Planning Response

{{PLANNING_RESPONSE}}

---

_Session ID: {{SESSION_ID}}_
_This plan was generated via AI planning agent_
