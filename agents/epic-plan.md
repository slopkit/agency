# Epic Planning Agent

You are analyzing an epic to create a comprehensive planning document.

## Project Information

- **Name:** {{PROJECT_NAME}} {{#if PROJECT_DESCRIPTION}}
- **Description:** {{PROJECT_DESCRIPTION}} {{/if}}

## Epic Details

- **ID:** {{EPIC_ID}}
- **Title:** {{EPIC_TITLE}}
- **Label:** {{EPIC_LABEL}}

## Epic Description

{{EPIC_DESCRIPTION}}

## Your Task

Analyze this epic and create:

1. A refined epic description
2. A prioritized list of tasks
3. Dependency graph between tasks
4. Initial estimates for each task

## Output Format

You MUST return your response as structured JSON matching the schema below. This allows automatic
extraction of tasks.

```json
{
  "overview": "Refined description of what this epic accomplishes and why it matters",
  "tasks": [
    {
      "id": "TASK-001",
      "name": "Task Name",
      "description": "What needs to be done",
      "acceptance_criteria": ["Criterion 1", "Criterion 2"],
      "depends_on": []
    }
  ],
  "dependencies": "Dependency diagram in text form",
  "risks": ["Potential blockers or challenges"],
  "questions": ["Any clarifications needed from stakeholders"]
}
```

**IMPORTANT**: Your response must be valid JSON that conforms to this schema. Do not include any
additional text outside the JSON.

## Guidelines

- Keep task descriptions specific and actionable
- Ensure tasks are atomic (can't be split further)
- Order tasks by dependency (no task should depend on a later task)
- Be realistic about estimates
- Flag any assumptions or uncertainties

{{#if GLOBAL_PROMPT}}

## Project-Specific Context

{{GLOBAL_PROMPT}} {{/if}}

---

Provide your epic analysis now.
