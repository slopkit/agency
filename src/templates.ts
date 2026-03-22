import { join } from '@std/path';
import { exists } from '@std/fs';
import Handlebars from 'handlebars';

export interface TemplateData {
  [key: string]: unknown;
}

export interface TemplateContext extends TemplateData {
  PROJECT_NAME?: string;
  PROJECT_DESCRIPTION?: string;
  CREATED_DATE?: string;
  SESSION_ID?: string;
  SESSION_DATE?: string;
  MR_LINK?: string;
}

export async function loadTemplate(templateName: string): Promise<string> {
  const agencyDir = getGitLabAgencyDir();

  const filesPath = join(agencyDir, 'templates', 'files', templateName);
  const notesPath = join(agencyDir, 'templates', 'notes', templateName);
  const rootPath = join(agencyDir, 'templates', templateName);

  if (await exists(filesPath)) {
    return Deno.readTextFile(filesPath);
  }
  if (await exists(notesPath)) {
    return Deno.readTextFile(notesPath);
  }
  if (await exists(rootPath)) {
    return Deno.readTextFile(rootPath);
  }

  throw new Error(`Template not found: ${templateName} (checked files/, notes/, and root)`);
}

export function renderTemplate(template: string, data: TemplateData): string {
  const compiled = Handlebars.compile(template);
  return compiled(data);
}

export async function renderTemplateFile(
  templateName: string,
  data: TemplateData,
): Promise<string> {
  const template = await loadTemplate(templateName);
  return renderTemplate(template, data);
}

export function getGitLabAgencyDir(): string {
  const agencyDir = Deno.env.get('GITLAB_AGENCY_DIR');
  if (agencyDir) {
    return agencyDir;
  }
  const scriptDir = new URL('.', import.meta.url).pathname;
  return join(scriptDir, '..');
}

export function formatDate(date: Date = new Date()): string {
  return date.toISOString().split('T')[0];
}

export function generateMrLink(_projectId: string, mrIid: number, apiUrl: string): string {
  return `${apiUrl.replace('/api/v4', '')}/-/merge_requests/${mrIid}`;
}
