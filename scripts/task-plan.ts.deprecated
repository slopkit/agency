#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { buildPrompt, loadTaskFile, serializeFrontmatter } from '../src/prompts.ts';
import { getBranchName, getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { parseBranchName } from '../src/types.ts';
import { runAgentLoop } from './agent-loop.ts';
import { log } from '../src/log.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'session-id'],
  boolean: ['resume'],
  default: { 'mr-iid': '', 'session-id': '', 'resume': false },
});

async function runTaskPlan() {
  const step = 'task-plan';
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const branch = getBranchName();

  log(step, 'Processing task plan', { mrIid, branch });

  const branchInfo = parseBranchName(branch);

  if (!branchInfo || branchInfo.entityType !== 'task') {
    log(step, 'Invalid task branch name', { branch });
    Deno.exit(1);
  }

  const taskId = branchInfo.id;
  log(step, 'Task identified', { taskId });

  const notes = await gitlab.getMergeRequestNotes(mrIid);
  const comments = notes.filter((n) => n.author.username !== 'gitlab-bot');
  const recentComments = comments.slice(-5).map((c) => `**${c.author.username}**: ${c.body}`).join(
    '\n\n',
  );

  const taskFile = await loadTaskFile(taskId);
  const taskTitle = (taskFile.frontmatter.title as string) || taskId;
  const taskDescription = taskFile.content;
  const taskDependsOn = (taskFile.frontmatter.depends_on as string[]) || [];

  const previousTasks: Array<{ id: string; summary: string; status: string }> = [];

  const prompt = await buildPrompt('task-plan', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    task: {
      id: taskId,
      title: taskTitle,
      epic: taskFile.epicLabel.replace(/^epic\//, ''),
      description: taskDescription,
      depends_on: taskDependsOn,
    },
    previousTasks,
    comment: recentComments,
    sessionContext: '',
  });

  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);

  const tempPromptPath = join(artifactsDir, `task-plan-${taskId}-${Date.now()}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);
  log(step, 'Wrote prompt file', { path: tempPromptPath });

  const result = await runAgentLoop(gitlab, mrIid, tempPromptPath, {
    sessionId: args['session-id'] || undefined,
    model: config.opencode.model,
    provider: config.opencode.provider,
    directory: projectDir,
  });

  log(step, 'Agent loop completed', {
    sessionId: result.sessionId,
    responseLength: result.response.length,
  });

  log(step, 'Agent response', { response: result.response.substring(0, 500) });

  await gitlab.createMergeRequestNote(
    mrIid,
    `## Task Planning Complete\n\n${result.response}\n\n**Session ID:** \`${result.sessionId}\``,
  );
  log(step, 'Posted completion note to MR', { mrIid });

  taskFile.frontmatter.status = 'ready';
  const updatedContent = serializeFrontmatter(taskFile.frontmatter, taskFile.content);

  const taskDir = join(projectDir, 'plans', taskFile.epicLabel, taskId);
  await ensureDir(taskDir);
  const planPath = join(taskDir, 'plan.md');
  await Deno.writeTextFile(planPath, updatedContent);
  log(step, 'Wrote plan file', { path: planPath });

  log(step, 'Task planning completed', { sessionId: result.sessionId });
}

if (import.meta.main) {
  await runTaskPlan();
}
