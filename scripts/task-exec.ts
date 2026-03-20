#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { buildPrompt, loadTaskFile } from '../src/prompts.ts';
import { getBranchName, getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { parseBranchName } from '../src/types.ts';
import { formatDate, renderTemplateFile } from '../src/templates.ts';
import { runAgentLoop } from './agent-loop.ts';
import { log } from '../src/log.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'session-id'],
  boolean: ['resume'],
  default: { 'mr-iid': '', 'session-id': '', 'resume': false },
});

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

async function runTaskExec() {
  const step = 'task-exec';
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const branch = getBranchName();

  log(step, 'Processing task execution', { mrIid, branch });

  const branchInfo = parseBranchName(branch);

  if (!branchInfo || branchInfo.entityType !== 'task') {
    log(step, 'Invalid task branch name', { branch });
    Deno.exit(1);
  }

  const taskId = branchInfo.id;
  log(step, 'Task identified', { taskId });

  const taskFile = await loadTaskFile(taskId);
  const taskTitle = (taskFile.frontmatter.title as string) || taskId;
  const taskDescription = taskFile.content;
  const taskDependsOn = (taskFile.frontmatter.depends_on as string[]) || [];

  const planPath = join(projectDir, 'plans', taskFile.epicLabel, taskId, 'plan.md');
  let planContent = taskFile.content;
  try {
    planContent = await Deno.readTextFile(planPath);
    log(step, 'Loaded plan file', { path: planPath });
  } catch {
    log(step, 'No plan file found, using task description', { taskId });
  }

  const previousTasks: Array<{ id: string; summary: string; status: string }> = [];

  const prompt = await buildPrompt('task-exec', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    task: {
      id: taskId,
      title: taskTitle,
      epic: taskFile.epicLabel,
      description: taskDescription,
      plan: planContent,
      depends_on: taskDependsOn,
    },
    previousTasks,
    comment: '',
    sessionContext: '',
  });

  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);

  const tempPromptPath = join(artifactsDir, `task-exec-${taskId}-${Date.now()}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);
  log(step, 'Wrote prompt file', { path: tempPromptPath });

  const result = await runAgentLoop(gitlab, mrIid, tempPromptPath, {
    sessionId: args['session-id'] || undefined,
    model: config.opencode.model,
    provider: config.opencode.provider,
  });

  log(step, 'Agent loop completed', {
    sessionId: result.sessionId,
    responseLength: result.response.length,
  });

  log(step, 'Agent response', { response: result.response.substring(0, 500) });

  const startDate = formatDate();

  const taskDir = join(projectDir, 'plans', taskFile.epicLabel, taskId);
  await ensureDir(taskDir);

  const execPath = join(taskDir, 'execution.md');

  const execContent = await renderTemplateFile('files/task-execution-active.md', {
    TASK_ID: taskId,
    START_DATE: startDate,
    CHANGES_MADE: result.response,
    SESSION_ID: result.sessionId,
  });

  await Deno.writeTextFile(execPath, execContent);
  log(step, 'Wrote execution file', { path: execPath });

  const relativeExecPath = join('plans', taskFile.epicLabel, taskId, 'execution.md');
  log(step, 'Committing execution report', { file: relativeExecPath });

  const addResult = await runCommand(['git', 'add', relativeExecPath], projectDir);
  if (!addResult.success) {
    log(step, 'Failed to stage execution file', { error: addResult.output });
  } else {
    const commitResult = await runCommand(
      ['git', 'commit', '-m', `docs: update execution report for ${taskId}`],
      projectDir,
    );
    if (!commitResult.success) {
      log(step, 'Failed to commit execution file', { error: commitResult.output });
    } else {
      log(step, 'Committed execution file', { output: commitResult.output });

      const pushResult = await runCommand(
        ['git', 'push', 'origin', `HEAD:refs/heads/${branch}`],
        projectDir,
      );
      if (!pushResult.success) {
        log(step, 'Failed to push execution file', { error: pushResult.output });
      } else {
        log(step, 'Pushed execution file to remote', { branch });
      }
    }
  }

  const noteContent = await renderTemplateFile('notes/mr-agent-output.md', {
    AGENT_TYPE: 'Task Execution Complete',
    AGENT_OUTPUT: result.response,
    SESSION_ID: result.sessionId,
    BLOCKED: false,
  });

  await gitlab.createMergeRequestNote(mrIid, noteContent);
  log(step, 'Posted completion note to MR', { mrIid });

  log(step, 'Task execution completed', { sessionId: result.sessionId });
}

if (import.meta.main) {
  await runTaskExec();
}
