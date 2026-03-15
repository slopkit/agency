# {{PROJECT_NAME}}

{{PROJECT_DESCRIPTION}}

## Quick Start

1. Configure your OpenCode API key in GitLab CI/CD variables:
   - Go to Settings > CI/CD > Variables
   - Add `OPENCODE_API_KEY` with your API key

2. Start brainstorming:
   - Go to CI/CD > Pipelines
   - Run the "brainstorm" job manually

3. Create epics and tasks following the workflow.

## File Structure

```
plans/
├── brainstorm.md          # Brainstorming transcript
├── summary.md             # Project summary
└── epic::XXX-slug/        # Epic directory
    ├── EPIC-XXX-slug.md   # Epic description
    └── TASK-XXX-slug/     # Task directory
        ├── plan.md        # Task plan
        └── execution.md   # Implementation log
```

## Configuration

Edit `gitlab-agency.config.ts` to customize:

- Project name and description
- OpenCode model and provider
- Global prompt context

## More Information

- [gitlab-agency documentation](https://gitlab.com/your-org/gitlab-agency)
- [OpenCode documentation](https://opencode.ai/docs)
