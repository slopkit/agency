#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { exists } from '@std/fs';
import { buildPrompt, loadTaskFile } from '../src/prompts.ts';
import { getBranchName, getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { parseBranchName } from '../src/types.ts';
import { runAgentLoop } from './agent-loop.ts';
import { log } from '../src/log.ts';
import { formatDate, renderTemplateFile } from '../src/templates.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'session-id'],
  boolean: ['resume'],
  default: { 'mr-iid': '', 'session-id': '', 'resume': false },
});

const OPENCODE_SERVER_URL = 'https://code.wsosnowski.pl';

function formatSessionLink(sessionId: string): string {
  return `[${sessionId}](${OPENCODE_SERVER_URL}/sessions/${sessionId})`;
}

async function runPlanUpdate() {
  const step = 'plan-update';
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const branch = getBranchName();

  log(step, 'Starting plan update workflow', { mrIid, branch });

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
  const epicLabel = taskFile.epicLabel;
  const epicSlug = epicLabel.replace(/^epic::/, '');

  const notes = await gitlab.getMergeRequestNotes(mrIid);
  const comments = notes.filter((n) => n.author.username !== 'gitlab-bot');
  const recentComments = comments.slice(-10).map((c) => `**${c.author.username}**: ${c.body}`).join(
    '\n\n',
  );

  const previousTasks: Array<{ id: string; summary: string; status: string }> = [];

  const prompt = await buildPrompt('planning', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    task: {
      id: taskId,
      title: taskTitle,
      epic: epicSlug,
      description: taskDescription,
      depends_on: taskDependsOn,
    },
    previousTasks,
    comment: recentComments,
    sessionContext: '',
  });

  const artifactsDir = join(projectDir, 'artifacts');
  const tempPromptPath = join(artifactsDir, `plan-update-${taskId}-${Date.now()}.md`);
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

  await gitlab.createMergeRequestNote(
    mrIid,
    `## Plan Updated\n\n${result.response}\n\n**Session:** ${formatSessionLink(result.sessionId)}`,
  );
  log(step, 'Posted update to MR', { mrIid });

  await gitlab.updateMergeRequest(mrIid, {
    labels: ['status::planning'],
  });
  log(step, 'Reaffirmed status::planning label', { mrIid });

  const planContent = await renderTemplateFile('files/planning-response.md', {
    TASK_ID: taskId,
    TASK_TITLE: taskTitle,
    EPIC_LABEL: epicLabel,
    EPIC_SLUG: epicSlug,
    TASK_DESCRIPTION: taskDescription,
    CREATED_DATE: formatDate(),
    PLANNING_RESPONSE: result.response,
    SESSION_ID: result.sessionId,
  });

  const taskDir = join(projectDir, 'plans', epicLabel, taskId);
  await exists(taskDir);

  const planPath = join(taskDir, 'plan.md');
  await Deno.writeTextFile(planPath, planContent);
  log(step, 'Updated plan file', { path: planPath });

  const authorName = Deno.env.get('GIT_AUTHOR_NAME') || 'CI Bot';
  const authorEmail = Deno.env.get('GIT_AUTHOR_EMAIL') || 'ci@gitlab-agency.local';

  try {
    await gitlab.updateFile(
      `plans/${epicLabel}/${taskId}/plan.md`,
      planContent,
      {
        message: `docs: update plan for ${taskId} based on feedback`,
        branch: branch,
        author_name: authorName,
        author_email: authorEmail,
      },
    );
    log(step, 'Updated plan file in branch', { branch });
  } catch {
    log(step, 'Could not update plan file in branch (file may not exist yet)');
  }

  log(step, 'Plan update workflow completed', { sessionId: result.sessionId });
}

if (import.meta.main) {
  await runPlanUpdate();
}
