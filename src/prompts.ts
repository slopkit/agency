import { join } from '@std/path';
import { exists } from '@std/fs';
import { getGitLabAgencyDir, getProjectDir, loadConfig } from './config.ts';
import { renderTemplate } from './templates.ts';

export interface PromptContext {
  projectName: string;
  projectDescription?: string;
  globalPrompt?: string;
  epic?: {
    id: string;
    title: string;
    label: string;
    description: string;
    tasks: string[];
  };
  task?: {
    id: string;
    title: string;
    epic: string;
    description: string;
    plan?: string;
    depends_on: string[];
  };
  previousTasks?: Array<{
    id: string;
    summary: string;
    status: string;
  }>;
  comment?: string;
  sessionContext?: string;
}

export async function loadPrompt(
  promptName: string,
  context: PromptContext,
): Promise<string> {
  const projectDir = getProjectDir();
  const agencyDir = getGitLabAgencyDir();

  const projectPromptPath = join(projectDir, 'agents', `${promptName}.md`);
  const agencyPromptPath = join(agencyDir, 'agents', `${promptName}.md`);

  let promptContent: string;

  if (await exists(projectPromptPath)) {
    promptContent = await Deno.readTextFile(projectPromptPath);
  } else if (await exists(agencyPromptPath)) {
    promptContent = await Deno.readTextFile(agencyPromptPath);
  } else {
    throw new Error(`Prompt file not found: ${promptName}.md`);
  }

  return interpolatePrompt(promptContent, context);
}

export async function loadSharedContext(): Promise<string> {
  const projectDir = getProjectDir();
  const agencyDir = getGitLabAgencyDir();

  const projectContextPath = join(projectDir, 'agents', 'shared', 'context.md');
  const agencyContextPath = join(agencyDir, 'agents', 'shared', 'context.md');

  let contextContent = '';

  if (await exists(projectContextPath)) {
    contextContent = await Deno.readTextFile(projectContextPath);
  }

  if (await exists(agencyContextPath)) {
    const agencyContext = await Deno.readTextFile(agencyContextPath);
    contextContent = contextContent
      ? `${contextContent}\n\n---\n\n${agencyContext}`
      : agencyContext;
  }

  return contextContent;
}

export async function buildPrompt(
  promptName: string,
  context: PromptContext,
): Promise<string> {
  const config = await loadConfig();
  const sharedContext = await loadSharedContext();

  const fullContext: PromptContext = {
    ...context,
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt || context.globalPrompt,
  };

  let prompt = await loadPrompt(promptName, fullContext);

  if (sharedContext) {
    prompt = `${sharedContext}\n\n---\n\n${prompt}`;
  }

  return prompt;
}

function interpolatePrompt(template: string, context: PromptContext): string {
  const data: Record<string, unknown> = {
    PROJECT_NAME: context.projectName || '',
    PROJECT_DESCRIPTION: context.projectDescription || '',
    GLOBAL_PROMPT: context.globalPrompt || '',
    TASK_ID: context.task?.id || '',
    TASK_TITLE: context.task?.title || '',
    TASK_EPIC: context.task?.epic || '',
    TASK_DESCRIPTION: context.task?.description || '',
    TASK_PLAN: context.task?.plan || '',
    TASK_DEPENDS_ON: context.task?.depends_on?.join(', ') || '',
    EPIC_ID: context.epic?.id || '',
    EPIC_TITLE: context.epic?.title || '',
    EPIC_LABEL: context.epic?.label || '',
    EPIC_DESCRIPTION: context.epic?.description || '',
    EPIC_TASKS: context.epic?.tasks?.join(', ') || '',
    COMMENT: context.comment || '',
    SESSION_CONTEXT: context.sessionContext || '',
  };

  if (context.previousTasks && context.previousTasks.length > 0) {
    data.PREVIOUS_TASKS = context.previousTasks
      .map((t) => `- **${t.id}**: ${t.summary} (${t.status})`)
      .join('\n');
  } else {
    data.PREVIOUS_TASKS = 'No previous tasks in this epic.';
  }

  return renderTemplate(template, data);
}

export async function loadFileContent(filePath: string): Promise<string> {
  const fullPath = join(getProjectDir(), filePath);
  if (await exists(fullPath)) {
    return Deno.readTextFile(fullPath);
  }
  return '';
}

export async function loadEpicFile(
  epicLabel: string,
): Promise<{ frontmatter: Record<string, unknown>; content: string }> {
  const projectDir = getProjectDir();
  const epicMatch = epicLabel.match(/^epic::(\d+)-(.+)$/);
  if (!epicMatch) {
    throw new Error(`Invalid epic label format: ${epicLabel}`);
  }

  const epicDir = join(projectDir, 'plans', epicLabel);
  const epicFiles: string[] = [];

  for await (const entry of Deno.readDir(epicDir)) {
    if (entry.isFile && entry.name.startsWith('EPIC-') && entry.name.endsWith('.md')) {
      epicFiles.push(entry.name);
    }
  }

  if (epicFiles.length === 0) {
    throw new Error(`Epic file not found in ${epicDir}`);
  }

  const epicFilePath = join(epicDir, epicFiles[0]);
  const content = await Deno.readTextFile(epicFilePath);

  return parseFrontmatter(content);
}

export async function loadTaskFile(
  taskId: string,
): Promise<{ frontmatter: Record<string, unknown>; content: string; epicLabel: string }> {
  const projectDir = getProjectDir();
  const taskMatch = taskId.match(/^TASK-(\d+)-(.+)$/);
  if (!taskMatch) {
    throw new Error(`Invalid task ID format: ${taskId}`);
  }

  const plansDir = join(projectDir, 'plans');

  for await (const epicEntry of Deno.readDir(plansDir)) {
    if (!epicEntry.isDirectory || !epicEntry.name.match(/^(epic::)?\d{3}-/)) continue;

    const epicDir = join(plansDir, epicEntry.name);

    for await (const taskEntry of Deno.readDir(epicDir)) {
      if (!taskEntry.isDirectory || !taskEntry.name.startsWith('TASK-')) continue;

      if (taskEntry.name === taskId || taskEntry.name.startsWith(`${taskId}-`)) {
        const planPath = join(epicDir, taskEntry.name, 'plan.md');
        if (await exists(planPath)) {
          const content = await Deno.readTextFile(planPath);
          const parsed = parseFrontmatter(content);
          return {
            frontmatter: parsed.frontmatter,
            content: parsed.content,
            epicLabel: epicEntry.name,
          };
        }
      }
    }
  }

  throw new Error(`Task file not found: ${taskId}`);
}

export function parseFrontmatter(
  content: string,
): { frontmatter: Record<string, unknown>; content: string } {
  const frontmatterRegex = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/;
  const match = content.match(frontmatterRegex);

  if (!match) {
    return { frontmatter: {}, content };
  }

  const frontmatterStr = match[1];
  const frontmatter: Record<string, unknown> = {};
  const lines = frontmatterStr.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const colonIndex = line.indexOf(':');
    if (colonIndex > 0) {
      const key = line.slice(0, colonIndex).trim();
      let value: unknown = line.slice(colonIndex + 1).trim();

      if (typeof value === 'string') {
        if (value.startsWith('[') && value.endsWith(']')) {
          const inner = value.slice(1, -1).trim();
          if (inner) {
            value = inner
              .split(',')
              .map((v) => v.trim().replace(/^["']|["']$/g, ''))
              .filter((v) => v);
          } else {
            value = [];
          }
        } else if (value === 'true' || value === 'false') {
          value = value === 'true';
        } else if (/^\d+$/.test(value)) {
          value = parseInt(value, 10);
        } else if (value === '') {
          // Check for YAML multiline array format
          const arrayItems: string[] = [];
          let j = i + 1;
          while (j < lines.length && lines[j].trim().startsWith('- ')) {
            const item = lines[j].trim().slice(2).trim().replace(/^["']|["']$/g, '');
            if (item) {
              arrayItems.push(item);
            }
            j++;
          }
          if (arrayItems.length > 0) {
            value = arrayItems;
            i = j - 1; // Skip the array items we've processed
          }
        } else {
          value = value.replace(/^["']|["']$/g, '');
        }
      }

      frontmatter[key] = value;
    }
  }

  return { frontmatter, content: match[2] };
}

export function serializeFrontmatter(
  frontmatter: Record<string, unknown>,
  content: string,
): string {
  const lines: string[] = ['---'];

  for (const [key, value] of Object.entries(frontmatter)) {
    if (Array.isArray(value)) {
      lines.push(
        `${key}: [${
          value.map((v) => typeof v === 'string' && v.includes(' ') ? `"${v}"` : v).join(', ')
        }]`,
      );
    } else if (typeof value === 'string') {
      lines.push(`${key}: ${value.includes(':') || value.includes('#') ? `"${value}"` : value}`);
    } else {
      lines.push(`${key}: ${value}`);
    }
  }

  lines.push('---', '', content);
  return lines.join('\n');
}

export const prompts = {
  loadPrompt,
  loadSharedContext,
  buildPrompt,
  loadFileContent,
  loadEpicFile,
  loadTaskFile,
  parseFrontmatter,
  serializeFrontmatter,
};
