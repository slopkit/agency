#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { join } from '@std/path';
import { parseFrontmatter, serializeFrontmatter } from '../src/prompts.ts';
import { STATUS_LABELS } from '../src/types.ts';
import type { GitLabClient } from '../src/gitlab.ts';
import { log } from '../src/log.ts';

export interface TaskFile {
  path: string;
  frontmatter: Record<string, unknown>;
  content: string;
  epicLabel: string;
  taskId: string;
}

export async function loadTaskFile(
  taskDir: string,
  epicLabel: string,
  taskId: string,
): Promise<TaskFile> {
  const planPath = join(taskDir, 'plan.md');
  const content = await Deno.readTextFile(planPath);
  const { frontmatter } = parseFrontmatter(content);

  return {
    path: planPath,
    frontmatter: frontmatter as Record<string, unknown>,
    content,
    epicLabel,
    taskId,
  };
}

export async function saveTaskFile(taskFile: TaskFile): Promise<void> {
  const updatedContent = serializeFrontmatter(taskFile.frontmatter, taskFile.content);
  await Deno.writeTextFile(taskFile.path, updatedContent);
}

export function getTaskStatus(taskFile: TaskFile): string {
  return (taskFile.frontmatter.status as string) || 'pending';
}

export function setTaskStatus(taskFile: TaskFile, status: string): void {
  taskFile.frontmatter.status = status;
}

export function getStatusLabel(status: string): string {
  return STATUS_LABELS[status as keyof typeof STATUS_LABELS] || 'status::pending';
}

export async function updateTaskStatus(
  gitlab: GitLabClient,
  taskFile: TaskFile,
  newStatus: string,
  options?: {
    mrIid?: number;
    issueIid?: number;
    commitMessage?: string;
    projectDir?: string;
  },
): Promise<void> {
  const step = 'task-status';
  const oldStatus = getTaskStatus(taskFile);

  if (oldStatus === newStatus) {
    log(step, 'Status unchanged, skipping update', { taskId: taskFile.taskId, status: newStatus });
    return;
  }

  log(step, 'Updating task status', {
    taskId: taskFile.taskId,
    oldStatus,
    newStatus,
  });

  setTaskStatus(taskFile, newStatus);
  await saveTaskFile(taskFile);
  log(step, 'Updated plan.md frontmatter', { path: taskFile.path, status: newStatus });

  const statusLabel = getStatusLabel(newStatus);

  if (options?.mrIid) {
    const currentLabels = await getMrLabels(gitlab, options.mrIid);
    const newLabels = currentLabels
      .filter((l) => !l.startsWith('status::'))
      .concat(statusLabel);

    await gitlab.updateMergeRequest(options.mrIid, { labels: newLabels });
    log(step, 'Updated MR labels', { mrIid: options.mrIid, labels: newLabels });
  }

  if (options?.issueIid) {
    const currentLabels = await getIssueLabels(gitlab, options.issueIid);
    const newLabels = currentLabels
      .filter((l) => !l.startsWith('status::'))
      .concat(statusLabel);

    await gitlab.updateIssue(options.issueIid, { labels: newLabels });
    log(step, 'Updated issue labels', { issueIid: options.issueIid, labels: newLabels });
  }

  if (options?.commitMessage && options?.projectDir) {
    const relativePath = taskFile.path.replace(options.projectDir + '/', '');
    const addResult = await runCommand(['git', 'add', relativePath], options.projectDir);
    if (addResult.success) {
      const commitResult = await runCommand(
        ['git', 'commit', '-m', options.commitMessage],
        options.projectDir,
      );
      if (commitResult.success) {
        log(step, 'Committed status update', { commitMessage: options.commitMessage });
      } else {
        log(step, 'Git commit failed (no changes or error)', { error: commitResult.output });
      }
    }
  }

  log(step, 'Task status update complete', { taskId: taskFile.taskId, status: newStatus });
}

async function getMrLabels(gitlab: GitLabClient, mrIid: number): Promise<string[]> {
  const mr = await gitlab.getMergeRequest(mrIid);
  return mr.labels || [];
}

async function getIssueLabels(gitlab: GitLabClient, issueIid: number): Promise<string[]> {
  const issue = await gitlab.getIssue(issueIid);
  return issue.labels || [];
}

async function runCommand(
  cmd: string[],
  cwd?: string,
): Promise<{ success: boolean; output: string }> {
  const process = new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    cwd,
    stdout: 'piped',
    stderr: 'piped',
  });
  const result = await process.output();
  const output = new TextDecoder().decode(result.stdout);
  const error = new TextDecoder().decode(result.stderr);
  return { success: result.success, output: result.success ? output : error };
}

export function buildTaskCommitMessage(taskId: string, action: string): string {
  return `${taskId}: ${action}`;
}
