import type { ProjectConfig } from 'gitlab-agency';

export default {
  name: '{{PROJECT_NAME}}',
  description: '{{PROJECT_DESCRIPTION}}',
  
  opencode: {
    model: 'claude-3-5-sonnet-20241022',
    provider: 'anthropic',
  },
  
  defaults: {
    epicPrefix: '',
    taskPrefix: '',
  },
  
  globalPrompt: `
## Project Context
Add your project-specific context here. This will be included in all agent prompts.

Examples:
- Architecture decisions
- Coding standards
- Key constraints
- Important files to reference
`,
} satisfies ProjectConfig;