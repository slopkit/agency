# Templates Directory

This directory contains all templates used by gitlab-agency for generating files and GitLab
comments.

## Index

### File Templates

| Template                                                               | Used By                  | When                                              |
| ---------------------------------------------------------------------- | ------------------------ | ------------------------------------------------- |
| [`files/brainstorm-output.md`](./files/brainstorm-output.md)           | `scripts/brainstorm.ts`  | After brainstorming session completes             |
| [`files/brainstorm-summary.md`](./files/brainstorm-summary.md)         | `scripts/brainstorm.ts`  | After brainstorming, generates structured summary |
| [`files/epic-description.md`](./files/epic-description.md)             | `scripts/epic-create.ts` | Creating a new epic file                          |
| [`files/task-plan.md`](./files/task-plan.md)                           | `scripts/task-plan.ts`   | Creating or updating task plan                    |
| [`files/task-plan-initial.md`](./files/task-plan-initial.md)           | `scripts/epic-merge.ts`  | Creating first task in epic                       |
| [`files/planning-response.md`](./files/planning-response.md)           | `scripts/planning.ts`    | Planning workflow response                        |
| [`files/task-execution-active.md`](./files/task-execution-active.md)   | `scripts/task-exec.ts`   | Task execution in progress                        |
| [`files/task-execution-blocked.md`](./files/task-execution-blocked.md) | `scripts/task-exec.ts`   | Task execution blocked                            |

### Note Templates

| Template                                                 | Used By                                        | When                               |
| -------------------------------------------------------- | ---------------------------------------------- | ---------------------------------- |
| [`notes/mr-agent-output.md`](./notes/mr-agent-output.md) | `scripts/task-plan.ts`, `scripts/task-exec.ts` | Posting agent output as MR comment |
| [`notes/mr-epic-merged.md`](./notes/mr-epic-merged.md)   | `scripts/epic-merge.ts`                        | Epic MR merged, announcing tasks   |
| [`notes/mr-task-created.md`](./notes/mr-task-created.md) | `scripts/epic-merge.ts`                        | New task created from epic         |

---

## File Templates

### [`files/brainstorm-output.md`](./files/brainstorm-output.md)

**Used by:** `scripts/brainstorm.ts`

**When:** After a brainstorming session completes, saves the full transcript.

**Variables:**

| Variable             | Type   | Description                      |
| -------------------- | ------ | -------------------------------- |
| `PROJECT_NAME`       | string | Project name                     |
| `SESSION_DATE`       | string | Date of the session (YYYY-MM-DD) |
| `BRAINSTORM_CONTENT` | string | Full transcript content          |
| `SESSION_ID`         | string | Agent session ID                 |

---

### [`files/brainstorm-summary.md`](./files/brainstorm-summary.md)

**Used by:** `scripts/brainstorm.ts`

**When:** After brainstorming, generates a structured summary.

**Variables:**

| Variable           | Type   | Description                                      |
| ------------------ | ------ | ------------------------------------------------ |
| `PROJECT_NAME`     | string | Project name                                     |
| `GENERATION_DATE`  | string | Date generated (YYYY-MM-DD)                      |
| `PROJECT_OVERVIEW` | string | High-level project overview                      |
| `OBJECTIVES`       | array  | List of `{ number, title, description }`         |
| `EPICS`            | array  | List of `{ id, title, description, task_count }` |
| `NEXT_STEPS`       | array  | List of next step strings                        |

---

### [`files/epic-description.md`](./files/epic-description.md)

**Used by:** `scripts/epic-create.ts`

**When:** Creating a new epic description file.

**Variables:**

| Variable           | Type   | Description                            |
| ------------------ | ------ | -------------------------------------- |
| `EPIC_ID`          | string | Epic ID (e.g., `EPIC-001`)             |
| `EPIC_TITLE`       | string | Epic title                             |
| `EPIC_LABEL`       | string | GitLab label (e.g., `epic::001-feature`) |
| `EPIC_DESCRIPTION` | string | Epic description                       |
| `EPIC_DEPENDS_ON`  | string | Comma-separated dependencies           |
| `EPIC_TASKS`       | string | Comma-separated task IDs               |
| `EPIC_FILENAME`    | string | Epic filename                          |
| `MR_LINK`          | string | Link to merge request                  |
| `CREATED_DATE`     | string | Creation date (YYYY-MM-DD)             |

---

### [`files/task-plan.md`](./files/task-plan.md)

**Used by:** `scripts/task-plan.ts`

**When:** Creating or updating a task plan file after refinement.

**Variables:**

| Variable               | Type   | Description                         |
| ---------------------- | ------ | ----------------------------------- |
| `TASK_ID`              | string | Task ID (e.g., `TASK-001`)          |
| `TASK_TITLE`           | string | Task title                          |
| `EPIC_LABEL`           | string | Parent epic label                   |
| `TASK_DESCRIPTION`     | string | Task description                    |
| `TASK_DEPENDS_ON`      | string | Comma-separated dependency IDs      |
| `CREATED_DATE`         | string | Creation date (YYYY-MM-DD)          |
| `ACCEPTANCE_CRITERIA`  | array  | List of acceptance criteria strings |
| `IMPLEMENTATION_NOTES` | string | Implementation notes from agent     |
| `MR_LINK`              | string | Link to merge request               |

---

### [`files/task-plan-initial.md`](./files/task-plan-initial.md)

**Used by:** `scripts/epic-merge.ts`

**When:** Creating the first task in an epic (initial setup task).

**Variables:** Same as [`files/task-plan.md`](./files/task-plan.md)

---

### [`files/planning-response.md`](./files/planning-response.md)

**Used by:** `scripts/planning.ts`, `scripts/plan-update.ts`

**When:** Creating the plan file from the AI planning agent response.

**Variables:**

| Variable             | Type   | Description                      |
| -------------------- | ------ | -------------------------------- |
| `TASK_ID`           | string | Task ID (e.g., `TASK-001`)     |
| `TASK_TITLE`        | string | Task title                      |
| `EPIC_LABEL`        | string | Parent epic label               |
| `EPIC_SLUG`         | string | Epic slug without prefix        |
| `TASK_DESCRIPTION`  | string | Original task description       |
| `CREATED_DATE`      | string | Creation date (YYYY-MM-DD)      |
| `PLANNING_RESPONSE` | string | AI agent's planning response    |
| `SESSION_ID`        | string | Agent session ID                |

---

### [`files/task-execution-active.md`](./files/task-execution-active.md)

**Used by:** `scripts/task-exec.ts`

**When:** Task execution is in progress (agent working on implementation).

**Variables:**

| Variable         | Type   | Description                      |
| ---------------- | ------ | -------------------------------- |
| `TASK_ID`        | string | Task ID                          |
| `START_DATE`     | string | Start date (YYYY-MM-DD)          |
| `CHANGES_MADE`   | string | Description of changes made      |
| `FILES_MODIFIED` | array  | List of modified files           |
| `DECISIONS`      | array  | List of `{ title, description }` |
| `SESSION_ID`     | string | Agent session ID                 |

---

### [`files/task-execution-blocked.md`](./files/task-execution-blocked.md)

**Used by:** `scripts/task-exec.ts`

**When:** Task execution is blocked and needs human input.

**Variables:**

| Variable              | Type   | Description                |
| --------------------- | ------ | -------------------------- |
| `TASK_ID`             | string | Task ID                    |
| `START_DATE`          | string | Start date (YYYY-MM-DD)    |
| `BLOCKER_DESCRIPTION` | string | Description of the blocker |
| `SESSION_ID`          | string | Agent session ID           |

---

## Note Templates

### [`notes/mr-agent-output.md`](./notes/mr-agent-output.md)

**Used by:** `scripts/task-plan.ts`, `scripts/task-exec.ts`

**When:** Posting agent output as a comment on a merge request.

**Variables:**

| Variable       | Type    | Description                                             |
| -------------- | ------- | ------------------------------------------------------- |
| `AGENT_TYPE`   | string  | Type of agent (e.g., "Task Planning", "Task Execution") |
| `AGENT_OUTPUT` | string  | Agent output content                                    |
| `SESSION_ID`   | string  | Agent session ID                                        |
| `BLOCKED`      | boolean | Whether the agent is blocked                            |

---

### [`notes/mr-epic-merged.md`](./notes/mr-epic-merged.md)

**Used by:** `scripts/epic-merge.ts`

**When:** Epic merge request is merged, announcing created tasks.

**Variables:**

| Variable        | Type   | Description             |
| --------------- | ------ | ----------------------- |
| `EPIC_LABEL`    | string | Epic label              |
| `EPIC_TITLE`    | string | Epic title              |
| `TASKS`         | array  | List of `{ id, title }` |
| `FIRST_TASK_ID` | string | ID of first task        |
| `MR_LINK`       | string | Link to merge request   |

---

### [`notes/mr-task-created.md`](./notes/mr-task-created.md)

**Used by:** `scripts/epic-merge.ts`

**When:** A new task is created from an epic.

**Variables:**

| Variable           | Type   | Description                 |
| ------------------ | ------ | --------------------------- |
| `TASK_ID`          | string | Task ID                     |
| `TASK_TITLE`       | string | Task title                  |
| `EPIC_LABEL`       | string | Parent epic label           |
| `TASK_DESCRIPTION` | string | Task description            |
| `DEPENDS_ON`       | array  | List of dependency task IDs |
| `MR_LINK`          | string | Link to merge request       |

---

## Template Syntax

Templates use a Handlebars-like syntax:

### Variable Substitution

```
{{VARIABLE_NAME}}
```

Replaces with the value of `VARIABLE_NAME`.

### Conditional Blocks

```
{{#if CONDITION}}
  Content shown when CONDITION is truthy
{{else}}
  Content shown when CONDITION is falsy
{{/if}}
```

### Array Iteration

```
{{#each ARRAY}}
  {{number}}. {{this.property}}
{{/each}}
```

Iterates over `ARRAY`. Use `{{number}}` for 1-based index, `{{this}}` for the item itself.

---

## Usage in Code

```typescript
import { renderTemplateFile } from '../src/templates.ts';

// Load and render a file template
const planContent = await renderTemplateFile('files/task-plan.md', {
  TASK_ID: 'TASK-001',
  TASK_TITLE: 'Setup Project',
  EPIC_LABEL: 'epic::001-initial-setup',
  // ... other variables
});

// Load and render a note template
const noteContent = await renderTemplateFile('notes/mr-agent-output.md', {
  AGENT_TYPE: 'Task Planning',
  AGENT_OUTPUT: 'Task plan has been refined...',
  SESSION_ID: 'session-uuid',
  BLOCKED: false,
});
```

---

## Adding New Templates

1. Create the template file in the appropriate directory:
   - `templates/files/` for files written to disk
   - `templates/notes/` for GitLab comments

2. Update the corresponding script to use the template:
   ```typescript
   const content = await renderTemplateFile('files/my-template.md', {
     MY_VARIABLE: 'value',
   });
   ```

3. Add documentation for the template in this README.
