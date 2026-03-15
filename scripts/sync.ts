#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-env

import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { createGitLabClient } from '../src/gitlab.ts';
import { getGitLabConfig, getProjectDir } from '../src/config.ts';
import { parseFrontmatter, serializeFrontmatter } from '../src/prompts.ts';
import { formatEpicLabel, formatTaskId, STATUS_LABELS } from '../src/types.ts';

async function syncFilesToIssues() {
  const projectDir = getProjectDir();
  const plansDir = join(projectDir, 'plans');
  const gitlab = createGitLabClient(getGitLabConfig());
  
  console.log('Starting sync: files → GitLab issues');
  
  await ensureStatusLabels(gitlab);
  
  for await (const epicEntry of Deno.readDir(plansDir)) {
    if (!epicEntry.isDirectory) continue;
    
    if (epicEntry.name.startsWith('epic::')) {
      await syncEpicDirectory(gitlab, join(plansDir, epicEntry.name), epicEntry.name);
    }
  }
  
  const brainstormPath = join(plansDir, 'brainstorm.md');
  const summaryPath = join(plansDir, 'summary.md');
  
  if (await exists(brainstormPath)) {
    console.log('Brainstorm file found at:', brainstormPath);
  }
  
  console.log('Sync completed.');
}

async function ensureStatusLabels(gitlab: ReturnType<typeof createGitLabClient>) {
  const statusLabels = [
    { name: 'status:pending', color: '#CCCCCC', description: 'Task is pending' },
    { name: 'status:planning', color: '#428BCA', description: 'Task is being planned' },
    { name: 'status:implementing', color: '#69D100', description: 'Task is being implemented' },
    { name: 'status:review', color: '#F0AD4E', description: 'Task is under review' },
    { name: 'status:blocked', color: '#D9534F', description: 'Task is blocked' },
    { name: 'status:completed', color: '#5CB85C', description: 'Task is completed' },
  ];
  
  for (const label of statusLabels) {
    await gitlab.ensureLabel(label.name, label.color, label.description);
  }
}

async function syncEpicDirectory(
  gitlab: ReturnType<typeof createGitLabClient>,
  epicDir: string,
  epicLabel: string
) {
  const epicFiles: string[] = [];
  
  for await (const entry of Deno.readDir(epicDir)) {
    if (entry.isFile && entry.name.startsWith('EPIC-') && entry.name.endsWith('.md')) {
      epicFiles.push(entry.name);
    }
  }
  
  if (epicFiles.length === 0) return;
  
  const epicFilePath = join(epicDir, epicFiles[0]);
  const content = await Deno.readTextFile(epicFilePath);
  const { frontmatter } = parseFrontmatter(content);
  
  const epicTitle = frontmatter.title as string || epicLabel;
  const epicStatus = (frontmatter.status as string) || 'planning';
  
  console.log(`Syncing epic: ${epicLabel}`);
  
  const taskDirs: string[] = [];
  for await (const entry of Deno.readDir(epicDir)) {
    if (entry.isDirectory && entry.name.startsWith('TASK-')) {
      taskDirs.push(entry.name);
    }
  }
  
  for (const taskDir of taskDirs) {
    await syncTaskDirectory(gitlab, join(epicDir, taskDir), epicLabel);
  }
}

async function syncTaskDirectory(
  gitlab: ReturnType<typeof createGitLabClient>,
  taskDir: string,
  epicLabel: string
) {
  const planPath = join(taskDir, 'plan.md');
  
  if (!await exists(planPath)) {
    console.log(`No plan.md found in ${taskDir}, skipping`);
    return;
  }
  
  const content = await Deno.readTextFile(planPath);
  const { frontmatter } = parseFrontmatter(content);
  
  const taskId = frontmatter.id as string;
  const taskTitle = frontmatter.title as string;
  const taskStatus = (frontmatter.status as string) || 'pending';
  const taskDependsOn = (frontmatter.depends_on as string[]) || [];
  
  console.log(`Syncing task: ${taskId}`);
  
  const statusLabel = STATUS_LABELS[taskStatus as keyof typeof STATUS_LABELS] || 'status:pending';
  
  const issueTitle = `${taskId}: ${taskTitle}`;
  
  try {
    const existingIssues = await gitlab.getIssue(parseInt(taskId.match(/\d+/)?.[0] || '0'));
    console.log(`Issue ${taskId} already exists, updating...`);
  } catch {
    const description = buildTaskDescription(taskDir, epicLabel);
    
    await gitlab.createIssue({
      title: issueTitle,
      description,
      labels: [epicLabel, statusLabel, ...taskDependsOn.map(d => `depends-on:${d}`)],
    });
    
    console.log(`Created issue for task: ${taskId}`);
  }
}

function buildTaskDescription(taskDir: string, epicLabel: string): string {
  return `# Task: ${taskDir.split('/').pop()}

**Epic:** \`${epicLabel}\`

## Plan
See plan.md for details.

## Execution Log
See execution.md for implementation details.
`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

if (import.meta.main) {
  await syncFilesToIssues();
}