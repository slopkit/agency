# Plans Directory

This directory contains all planning artifacts for the project.

## Structure

```
plans/
├── brainstorm.md          # Full brainstorming session transcript
├── summary.md             # Brainstorming summary
└── {epic-label}/          # Epic-specific directory (e.g., epic::001-feature-setup)
    ├── EPIC-{num}-{desc}.md    # Epic description
    └── TASK-{num}-{desc}/      # Task directory
        ├── plan.md             # Task plan (frontier stage)
        └── execution.md        # Implementation log (execution stage)
```

## Workflow

1. **Brainstorming** - Run `setup.sh` then trigger "brainstorm" CI job to create initial project
   vision
2. **Epic Creation** - Epics are created as merge requests with `plan/EPIC-{num}-{desc}` branches
3. **Task Planning** - Tasks are created within epics with `plan/TASK-{num}-{desc}` branches
4. **Implementation** - Implementation uses `execute/TASK-{num}-{desc}` branches

## Labels

- **Epic labels**: `epic::{number}-{description}` (e.g., `epic::001-auth-system`)
- **Status labels**: `status:pending`, `status:planning`, `status:implementing`, `status:blocked`,
  `status:completed`
