# {{PROJECT_NAME}}

{{PROJECT_DESCRIPTION}}

## Setup

### Required CI/CD Variables

Before running pipelines, configure these variables in Settings > CI/CD > Variables:

1. **GITLAB_AGENCY_IMAGE** (required): The Docker image to use for CI jobs
   - Example: `registry.example.com/group/gitlab-agency:latest`
   - If using the same GitLab instance as gitlab-agency:
     ```
     registry.techtailors.net/dev-agency/gitlab-agency:latest
     ```

2. **OPENCODE_API_KEY** (optional): Your OpenCode API key for AI features

## Quick Start

1. Configure the CI/CD variables above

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
