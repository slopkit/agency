## 🔀 Epic Merged

**Epic:** `{{EPIC_LABEL}}` **Title:** {{EPIC_TITLE}}

### Tasks Created

{{#each TASKS}}
{{number}}. `{{this.id}}`: {{this.title}}
{{/each}}

### Next Steps

The first task `{{FIRST_TASK_ID}}` has been queued for planning.

---

_Merge Request: {{MR_LINK}}_
