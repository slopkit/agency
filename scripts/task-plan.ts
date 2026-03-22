#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

/**
 * Task Plan Script
 *
 * Called when a planning MR is created. Sets up the repository via the clone service,
 * runs the agent to generate a detailed task plan, and pushes the changes.
 */

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { buildPrompt, loadTaskFile } from '../src/prompts.ts';
import {
  getBranchName,
  getCloneServerUrl,
  getMergeRequestIid,
  getProjectDir,
  loadConfig,
} from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { parseBranchName } from '../src/types.ts';
import { formatDate, renderTemplateFile } from '../src/templates.ts';
import { runAgentLoop } from './agent-loop.ts';
import { log, logError } from '../src/log.ts';
import { prepareRemoteWorkspace, pushRemoteWorkspace, type RemoteWorkspace } from '../src/agent.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'session-id'],
  boolean: ['resume'],
  default: { 'mr-iid': '', 'session-id': '', 'resume': false },
});

const CI_REPOSITORY_URL = Deno.env.get('CI_REPOSITORY_URL');
const CI_COMMIT_SHA = Deno.env.get('CI_COMMIT_SHA');

function extractCleanRepoUrl(repositoryUrl: string): string {
  try {
    const url = new URL(repositoryUrl);
    url.username = '';
    url.password = '';
    return url.toString().replace(/\.git$/, '');
  } catch {
    return repositoryUrl;
  }
}

async function runTaskPlan() {
  const step = 'task-plan';
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const branch = getBranchName();

  log(step, 'Starting task planning workflow', { mrIid, branch });

  const branchInfo = parseBranchName(branch);

  if (!branchInfo || branchInfo.entityType !== 'task') {
    log(step, 'Invalid task branch name', { branch, expected: 'plan/TASK-XXX-slug' });
    Deno.exit(1);
  }

  const taskId = branchInfo.id;
  log(step, 'Task identified', { taskId });

  // Set status to planning
  if (!args.resume) {
    await gitlab.updateMergeRequest(mrIid, {
      labels: ['status::planning'],
    });
    log(step, 'Set task status to planning', { mrIid });
  }

  // Load task file
  let taskFile;
  try {
    taskFile = await loadTaskFile(taskId);
    log(step, 'Loaded task file', { taskId });
  } catch (e) {
    logError(step, 'Failed to load task file', e);
    Deno.exit(1);
  }

  const taskTitle = (taskFile.frontmatter.title as string) || taskId;
  const taskDescription = taskFile.content;
  const taskDependsOn = (taskFile.frontmatter.depends_on as string[]) || [];
  const epicLabel = taskFile.epicLabel;
  const epicSlug = epicLabel.replace(/^epic::/, '');

  log(step, 'Task details loaded', { taskTitle, epicLabel, taskDependsOn });

  // Get MR comments for context
  const notes = await gitlab.getMergeRequestNotes(mrIid);
  const comments = notes.filter((n) => n.author.username !== 'gitlab-bot');
  const recentComments = comments.slice(-10).map((c) => `**${c.author.username}**: ${c.body}`).join(
    '\n\n',
  );

  log(step, 'Loaded MR comments', { count: comments.length });

  // Build the prompt
  const prompt = await buildPrompt('task-plan', {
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
    comment: recentComments,
  });

  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);

  const tempPromptPath = join(artifactsDir, `task-plan-${taskId}-${Date.now()}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);
  log(step, 'Wrote prompt file', { path: tempPromptPath });

  // Set up workspace
  let workspace: RemoteWorkspace | null = null;
  let workDirectory = projectDir;

  if (CI_REPOSITORY_URL) {
    const cloneServerUrl = getCloneServerUrl();
    log(step, 'Using remote workspace mode', { cloneServerUrl });

    const gitlabToken = Deno.env.get('GITLAB_TOKEN') || '';
    const cleanRepoUrl = extractCleanRepoUrl(CI_REPOSITORY_URL);

    log(step, 'Cloning repository via clone service', {
      repoUrl: cleanRepoUrl,
      branch,
      commit: CI_COMMIT_SHA,
      hasAuth: !!gitlabToken,
    });

    workspace = await prepareRemoteWorkspace(cleanRepoUrl, branch, 'oauth2', gitlabToken);
    workDirectory = workspace.directory;

    log(step, 'Remote workspace ready', { directory: workDirectory });
  } else {
    log(step, 'Using local workspace mode', { directory: projectDir });
  }

  // Run the agent
  log(step, 'Running agent to generate task plan...');

  const result = await runAgentLoop(gitlab, mrIid, tempPromptPath, {
    sessionId: args['session-id'] || undefined,
    model: config.opencode.model,
    provider: config.opencode.provider,
    directory: workDirectory,
  });

  log(step, 'Agent loop completed', {
    sessionId: result.sessionId,
    responseLength: result.response.length,
  });

  log(step, 'Agent response preview', { response: result.response.substring(0, 500) });

  // Push changes if using remote workspace
  if (workspace) {
    log(step, 'Pushing plan changes via clone service', { directory: workspace.directory, branch });

    const authorName = Deno.env.get('GIT_AUTHOR_NAME') || 'Don Agent';
    const authorEmail = Deno.env.get('GIT_AUTHOR_EMAIL') || 'agent@wito.dev';

    await pushRemoteWorkspace(
      workspace,
      `feat: plan ${taskId} [skip ci]`,
      authorName,
      authorEmail,
    );

    log(step, 'Changes pushed successfully');
  }

  // Post summary comment
  const startDate = formatDate();
  const summaryComment = await renderTemplateFile('files/task-plan-comment.md', {
    TASK_ID: taskId,
    TASK_TITLE: taskTitle,
    EPIC_LABEL: epicLabel,
    CREATED_DATE: startDate,
    SESSION_LINK: result.sessionId
      ? `[${result.sessionId}](https://code.wsosnowski.pl/sessions/${result.sessionId})`
      : 'N/A',
  });

  await gitlab.createMergeRequestNote(mrIid, summaryComment);
  log(step, 'Posted planning summary to MR', { mrIid });

  // Update status to ready for implementation
  await gitlab.updateMergeRequest(mrIid, {
    labels: [epicLabel, 'status::planning'],
  });
  log(step, 'Updated MR labels', { mrIid, labels: [epicLabel, 'status::planning'] });

  log(step, 'Task planning completed successfully', { taskId, sessionId: result.sessionId });
}

if (import.meta.main) {
  await runTaskPlan();
}
