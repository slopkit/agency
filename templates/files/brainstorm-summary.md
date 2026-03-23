# Project Summary

**Project:** {{PROJECT_NAME}} **Generated:** {{GENERATION_DATE}}

## Overview

{{PROJECT_OVERVIEW}}

## Key Objectives

{{#each OBJECTIVES}} {{number}}. **{{this.title}}**: {{this.description}} {{/each}}

## Epics

{{#each EPICS}}

### {{this.id}}: {{this.title}}

{{this.description}}

**Tasks:** {{this.task_count}} {{/each}}

## Next Steps

{{#each NEXT_STEPS}} {{number}}. {{this}} {{/each}}

---

_This summary was generated from the brainstorming session._
