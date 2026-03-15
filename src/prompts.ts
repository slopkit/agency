import { join } from '@std/path';
import { exists } from '@std/fs';
import type { ProjectConfig } from './types.ts';
import { getGitLabAgencyDir, getProjectDir, loadConfig } from './config.ts';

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
  context: PromptContext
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
    contextContent = contextContent ? `${contextContent}\n\n---\n\n${agencyContext}` : agencyContext;
  }
  
  return contextContent;
}

export async function buildPrompt(
  promptName: string,
  context: PromptContext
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
  let result = template;
  
  result = result.replace(/\{\{PROJECT_NAME\}\}/g, context.projectName || '');
  result = result.replace(/\{\{PROJECT_DESCRIPTION\}\}/g, context.projectDescription || '');
  result = result.replace(/\{\{GLOBAL_PROMPT\}\}/g, context.globalPrompt || '');
  
  if (context.epic) {
    result = result.replace(/\{\{EPIC_ID\}\}/g, context.epic.id);
    result = result.replace(/\{\{EPIC_TITLE\}\}/g, context.epic.title);
    result = result.replace(/\{\{EPIC_LABEL\}\}/g, context.epic.label);
    result = result.replace(/\{\{EPIC_DESCRIPTION\}\}/g, context.epic.description);
    result = result.replace(/\{\{EPIC_TASKS\}\}/g, context.epic.tasks.join(', '));
  }
  
  if (context.task) {
    result = result.replace(/\{\{TASK_ID\}\}/g, context.task.id);
    result = result.replace(/\{\{TASK_TITLE\}\}/g, context.task.title);
    result = result.replace(/\{\{TASK_EPIC\}\}/g, context.task.epic);
    result = result.replace(/\{\{TASK_DESCRIPTION\}\}/g, context.task.description);
    result = result.replace(/\{\{TASK_PLAN\}\}/g, context.task.plan || '');
    result = result.replace(/\{\{TASK_DEPENDS_ON\}\}/g, context.task.depends_on.join(', '));
  }
  
  if (context.previousTasks && context.previousTasks.length > 0) {
    const previousTasksStr = context.previousTasks
      .map(t => `- **${t.id}**: ${t.summary} (${t.status})`)
      .join('\n');
    result = result.replace(/\{\{PREVIOUS_TASKS\}\}/g, previousTasksStr);
  } else {
    result = result.replace(/\{\{PREVIOUS_TASKS\}\}/g, 'No previous tasks in this epic.');
  }
  
  if (context.comment) {
    result = result.replace(/\{\{COMMENT\}\}/g, context.comment);
  }
  
  if (context.sessionContext) {
    result = result.replace(/\{\{SESSION_CONTEXT\}\}/g, context.sessionContext);
  }
  
  return result;
}

export async function loadFileContent(filePath: string): Promise<string> {
  const fullPath = join(getProjectDir(), filePath);
  if (await exists(fullPath)) {
    return Deno.readTextFile(fullPath);
  }
  return '';
}

export async function loadEpicFile(epicLabel: string): Promise<{ frontmatter: Record<string, unknown>; content: string }> {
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

export async function loadTaskFile(taskId: string): Promise<{ frontmatter: Record<string, unknown>; content: string; epicLabel: string }> {
  const projectDir = getProjectDir();
  const taskMatch = taskId.match(/^TASK-(\d+)-(.+)$/);
  if (!taskMatch) {
    throw new Error(`Invalid task ID format: ${taskId}`);
  }
  
  const plansDir = join(projectDir, 'plans');
  
  for await (const epicEntry of Deno.readDir(plansDir)) {
    if (!epicEntry.isDirectory || !epicEntry.name.startsWith('epic::')) continue;
    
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

export function parseFrontmatter(content: string): { frontmatter: Record<string, unknown>; content: string } {
  const frontmatterRegex = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/;
  const match = content.match(frontmatterRegex);
  
  if (!match) {
    return { frontmatter: {}, content };
  }
  
  const frontmatterStr = match[1];
  const frontmatter: Record<string, unknown> = {};
  
  for (const line of frontmatterStr.split('\n')) {
    const colonIndex = line.indexOf(':');
    if (colonIndex > 0) {
      const key = line.slice(0, colonIndex).trim();
      let value: unknown = line.slice(colonIndex + 1).trim();
      
      if (typeof value === 'string') {
        if (value.startsWith('[') && value.endsWith(']')) {
          value = value
            .slice(1, -1)
            .split(',')
            .map(v => v.trim().replace(/^["']|["']$/g, ''))
            .filter(v => v);
        } else if (value === 'true' || value === 'false') {
          value = value === 'true';
        } else if (/^\d+$/.test(value)) {
          value = parseInt(value, 10);
        } else {
          value = value.replace(/^["']|["']$/g, '');
        }
      }
      
      frontmatter[key] = value;
    }
  }
  
  return { frontmatter, content: match[2] };
}

export function serializeFrontmatter(frontmatter: Record<string, unknown>, content: string): string {
  const lines: string[] = ['---'];
  
  for (const [key, value] of Object.entries(frontmatter)) {
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map(v => typeof v === 'string' && v.includes(' ') ? `"${v}"` : v).join(', ')}]`);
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