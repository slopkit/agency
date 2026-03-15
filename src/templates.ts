import { join } from '@std/path';
import { exists } from '@std/fs';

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
  
  // Check both files/ and notes/ subdirectories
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
  let result = template;
  
  for (const [key, value] of Object.entries(data)) {
    const placeholder = new RegExp(`\\{\\{${key}\\}\\}`, 'g');
    
    if (value === null || value === undefined) {
      result = result.replace(placeholder, '');
    } else if (Array.isArray(value)) {
      result = result.replace(placeholder, value.join(', '));
    } else if (typeof value === 'object') {
      result = result.replace(placeholder, JSON.stringify(value));
    } else {
      result = result.replace(placeholder, String(value));
    }
  }
  
  result = processEachBlocks(result, data);
  result = processConditionals(result, data);
  result = processNumberedLists(result, data);
  
  return result;
}

function processEachBlocks(template: string, data: TemplateData): string {
  const eachRegex = /\{\{#each\s+(\w+)\}\}([\s\S]*?)\{\{\/each\}\}/g;
  
  return template.replace(eachRegex, (_, arrayKey, block) => {
    const array = data[arrayKey];
    if (!Array.isArray(array)) return '';
    
    return array.map((item: unknown, index: number) => {
      let itemBlock = block;
      
      if (typeof item === 'object' && item !== null) {
        for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
          itemBlock = itemBlock.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
        }
      } else {
        itemBlock = itemBlock.replace(/\{\{this\}\}/g, String(item));
      }
      
      itemBlock = itemBlock.replace(/\{\{number\}\}/g, String(index + 1));
      
      return itemBlock;
    }).join('');
  });
}

function processConditionals(template: string, data: TemplateData): string {
  const ifRegex = /\{\{#if\s+(\w+)\}\}([\s\S]*?)\{\{else\}\}([\s\S]*?)\{\{\/if\}\}/g;
  const ifSimpleRegex = /\{\{#if\s+(\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g;
  
  let result = template.replace(ifRegex, (_, key, ifBlock, elseBlock) => {
    const value = data[key];
    return value ? ifBlock : elseBlock;
  });
  
  result = result.replace(ifSimpleRegex, (_, key, block) => {
    const value = data[key];
    return value ? block : '';
  });
  
  return result;
}

function processNumberedLists(template: string, data: TemplateData): string {
  return template.replace(/\{\{number\}\}/g, (_, offset, string) => {
    const before = string.substring(0, offset);
    const newlines = (before.match(/\n/g) || []).length;
    return String((newlines % 10) + 1);
  });
}

export async function renderTemplateFile(
  templateName: string,
  data: TemplateData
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

export function generateMrLink(projectId: string, mrIid: number, apiUrl: string): string {
  const projectPath = projectId.replace('/', '%2F');
  return `${apiUrl.replace('/api/v4', '')}/-/merge_requests/${mrIid}`;
}