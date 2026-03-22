# gitlab-agency

AI-agent-driven development workflows for GitLab. This repository serves as both:

1. A **tool repository** containing all workflow logic, scripts, and agent prompts
2. A **project template source** for scaffolding new projects

## Table of Contents

- [Features](#features)
- [Quick Start](#quick-start)
- [Project Structure](#project-structure)
- [Running Scripts](#running-scripts)
- [Workflow](#workflow)
- [Configuration](#configuration)
- [Customization](#customization)
- [Docker Image](#docker-image)
- [Development](#development)
- [License](#license)
- [Project Template Files](#project-template-files)

## Features

- **Structured Workflow**: Brainstorming → Epics → Tasks → Implementation
- **AI-Powered Agents**: OpenCode agents for planning and execution
- **GitLab Integration**: Native merge request and issue management
- **Asynchronous Collaboration**: Agents work independently with progress tracking

## Quick Start

### Create a New Project

```bash
# Clone the repository
git clone https://gitlab.com/your-org/gitlab-agency.git
cd gitlab-agency

# Cache dependencies
deno task cache

# Run setup script
./setup.ts my-project --description "A cool project"

# Or use deno task
deno task setup my-project --description "A cool project"

# Navigate to new project
cd my-project

# Initialize git and push
git init
git add .
git commit -m "Initial commit"
git remote add origin git@gitlab.com:your-org/my-project.git
git push -u origin master
```

### Configure OpenCode

Add your OpenCode API key to GitLab CI/CD variables:

1. Go to **Settings > CI/CD > Variables**
2. Add `OPENCODE_API_KEY` with your API key

## Project Structure

```
gitlab-agency/
├── .gitlab-ci.yml              # CI pipeline for this repository
├── Dockerfile                   # Docker image for running agents
├── setup.ts                     # Project scaffolding script
├── deno.json                   # Deno configuration with exports
├── src/
│   ├── mod.ts                  # Module exports
│   ├── types.ts                # TypeScript types
│   ├── config.ts               # Configuration loading
│   ├── agent.ts                # OpenCode SDK wrapper
│   ├── gitlab.ts               # GitLab API client
│   ├── prompts.ts              # Prompt loading/interpolation
│   └── templates.ts             # Template rendering
├── scripts/                    # Executable scripts (with shebangs)
│   ├── sync.ts                 # Sync files to GitLab issues
│   ├── brainstorm.ts           # Interactive brainstorming
│   ├── epic-create.ts          # Epic planning agent
│   ├── epic-merge.ts           # Create tasks from merged epics
│   ├── planning.ts             # AI-powered planning workflow
│   ├── plan-update.ts          # Update plan from MR comments
│   ├── plan-complete.ts        # Handle plan completion/merge
│   └── task-exec.ts            # Task execution agent
├── agents/
│   ├── shared/
│   │   └── context.md           # Shared context for all agents
│   ├── brainstorm.md           # Brainstorming agent prompt
│   ├── epic-plan.md            # Epic planning prompt
│   ├── planning.md             # AI planning prompt
│   └── task-exec.md            # Task execution prompt
├── templates/
│   ├── epic.md                 # Epic file template
│   ├── plan.md                 # Task plan template
│   ├── execution.md            # Execution log template
│   ├── brainstorm.md           # Brainstorm output template
│   ├── summary.md              # Summary template
│   └── notes/                  # GitLab note templates
│       ├── agent-output.md
│       ├── task-created.md
│       └── epic-merged.md
└── project-template/           # Template for new projects
    ├── .gitlab-ci.yml          # CI pipeline for new projects
    ├── gitlab-agency.config.ts # Config template
    ├── plans/README.md
    └── agents/README.md
```

## Running Scripts

All scripts have shebangs with specific permissions and can be run directly:

```bash
# Make scripts executable (if needed)
chmod +x scripts/*.ts setup.ts

# Run directly
./scripts/sync.ts
./scripts/brainstorm.ts

# Or via deno task
deno task sync
deno task brainstorm
```

**Script Permissions:**

- `setup.ts`: `--allow-read --allow-write --allow-env`
- `scripts/*.ts`: `--allow-read --allow-write --allow-net --allow-env`

**Note:** `scripts/task-plan.ts` is deprecated - use `scripts/planning.ts` instead.

## Workflow

### Phase 0: Project Launch

```bash
./setup.ts <project-name>
```

### Phase 1: Brainstorming

- Trigger "brainstorm" CI job manually
- Interact with the agent to define project vision
- Output: `plans/brainstorm.md` and `plans/summary.md`

### Phase 2: Epic Planning

- Create branch: `plan/EPIC-001-feature-name`
- Add `plans/001-feature-name/EPIC-001-feature-name.md`
- Create merge request
- Agent refines epic based on comments

### Phase 3: Task Creation

- When epic MR merges, tasks are created automatically
- Each task gets a plan MR: `plan/TASK-001-task-name`

### Phase 4: Task Planning (AI-Powered)

The planning workflow is an interactive AI-powered process:

1. **Start Planning**: Create a branch `plan/TASK-XXX-slug` with task description
2. **Initial Status**: MR created without status label
3. **AI Planning**: 
   - Task marked as `status::pending`
   - Original description copied to MR comment
   - AI agent creates initial plan
   - Plan posted to MR, status changes to `status::planning`
4. **Interactive Refinement**:
   - MR comments trigger agent to update plan
   - Agent asks questions using `[QUESTION]` marker
   - Plan file updated on branch
5. **Completion**: When MR merged:
   - Task status changes to `status::implementing`
   - Task description replaced with plan
   - Implementation phase triggered

**Key Scripts:**
- `scripts/planning.ts` - Main planning workflow
- `scripts/plan-update.ts` - Update plan from MR comments
- `scripts/plan-complete.ts` - Handle plan completion/merge

### Phase 5: Implementation

- When plan MR merges, execution MR created: `execute/TASK-001-task-name`
- Agent implements the task
- Progress logged in `execution.md`

## Configuration

### Project Config (gitlab-agency.config.ts)

```typescript
import type { ProjectConfig } from 'gitlab-agency';

export default {
  name: 'my-project',
  description: 'Project description',

  opencode: {
    model: 'claude-3-5-sonnet-20241022',
    provider: 'anthropic',
  },

  globalPrompt: `
    ## Project Context
    Custom context for your project...
  `,
} satisfies ProjectConfig;
```

### Environment Variables

| Variable                | Description                                        |
| ----------------------- | -------------------------------------------------- |
| `OPENCODE_API_KEY`      | OpenCode API key (set in GitLab CI/CD variables)   |
| `GITLAB_AGENCY_VERSION` | Branch/tag of gitlab-agency to use (default: main) |
| `OPENCODE_MODEL`        | Override default model                             |
| `OPENCODE_PROVIDER`     | Override default provider                          |

## Customization

### Override Agent Prompts

Place custom prompts in your project's `agents/` directory:

- `agents/brainstorm.md` - Override brainstorming prompt
- `agents/epic-plan.md` - Override epic planning prompt
- `agents/task-plan.md` - Override task planning prompt
- `agents/task-exec.md` - Override task execution prompt
- `agents/shared/context.md` - Override shared context

### Templates

Override file templates by placing them in your project's root `templates/` directory.

## Docker Image

The included Dockerfile creates an image with all scripts pre-installed:

```bash
# Build
docker build -t gitlab-agency .

# Run
docker run --rm -v $(pwd):/workspace gitlab-agency scripts/sync.ts
```

## Development

### Run Tests

```bash
deno test --allow-all src/
```

### Type Check

```bash
deno check src/mod.ts scripts/*.ts setup.ts
```

### Format Code

```bash
deno fmt src/ scripts/ setup.ts
```

## License

AGPL-3.0 - See LICENSE file for details.

## Project Template Files

This repository also contains template files in `project-template/` for scaffolding new projects.

### Files

| File                      | Description                              |
| ------------------------- | ---------------------------------------- |
| `.gitignore`              | Standard ignores for Deno projects       |
| `.gitlab-ci.yml`          | CI/CD pipeline referencing gitlab-agency |
| `gitlab-agency.config.ts` | Project configuration template           |
| `README.md`               | README template for new projects         |
| `plans/README.md`         | Plans directory documentation            |
| `agents/README.md`        | Agents directory documentation           |

### Placeholders

Templates use these placeholders replaced during scaffolding:

| Placeholder               | Replaced by                           |
| ------------------------- | ------------------------------------- |
| `{{PROJECT_NAME}}`        | Project name                          |
| `{{PROJECT_DESCRIPTION}}` | Project description                   |
| `${TEMPLATE_VERSION}`     | gitlab-agency version (default: main) |

### Customization

Projects can override templates by placing files in their root before running setup.
