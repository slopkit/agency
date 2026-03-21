## 📋 Task Created

**Task:** `{{TASK_ID}}` **Title:** {{TASK_TITLE}} **Epic:** `{{EPIC_LABEL}}`

### Description

{{TASK_DESCRIPTION}}

### Depends On

{{#if DEPENDS_ON}} {{#each DEPENDS_ON}}

- {{this}} {{/each}} {{else}} _No dependencies_ {{/if}}

---

_View the task plan: {{MR_LINK}}_
