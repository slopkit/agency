#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { buildPrompt, loadTaskFile } from '../src/prompts.ts';
import {
  getBranchName,
  getCloneServerUrl,
  getMergeRequestIid,
  getOpenCodeConfig,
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
      epic: taskFile.epicLabel.replace(/^epic\//, ''),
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

  let workspace: RemoteWorkspace | null = null;
  let workDirectory = projectDir;

  if (CI_REPOSITORY_URL) {
    const cloneServerUrl = getCloneServerUrl();
    log(step, 'Using remote workspace mode', { cloneServerUrl });

    const gitlabToken = Deno.env.get('GITLAB_TOKEN') || '';
    const cleanRepoUrl = extractCleanRepoUrl(CI_REPOSITORY_URL!);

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

  log(step, 'Agent response', { response: result.response.substring(0, 500) });

  const startDate = formatDate();

  if (workspace) {
    const taskDir = join(workspace.directory, 'plans', taskFile.epicLabel, taskId);
    await ensureDir(taskDir);

    const execPath = join(taskDir, 'execution.md');

    const execContent = await renderTemplateFile('files/task-execution-active.md', {
      TASK_ID: taskId,
      START_DATE: startDate,
      CHANGES_MADE: result.response,
      SESSION_ID: result.sessionId,
      OPENCODE_URL: getOpenCodeConfig().serverUrl,
      WORKSPACE_PATH: btoa(workspace.directory),
    });

    await Deno.writeTextFile(execPath, execContent);
    log(step, 'Wrote execution file', { path: execPath });

    log(step, 'Pushing changes via clone service', { directory: workspace.directory, branch });

    const authorName = Deno.env.get('GIT_AUTHOR_NAME') || 'Don Agent';
    const authorEmail = Deno.env.get('GIT_AUTHOR_EMAIL') || 'agent@wito.dev';

    await pushRemoteWorkspace(
      workspace,
      `feat: implement ${taskId} [skip ci]`,
      authorName,
      authorEmail,
    );

    const localTaskDir = join(projectDir, 'plans', taskFile.epicLabel, taskId);
    await ensureDir(localTaskDir);
    const localExecPath = join(localTaskDir, 'execution.md');
    await Deno.writeTextFile(localExecPath, execContent);
    log(step, 'Wrote execution file to local artifacts', { path: localExecPath });

    const relativeExecPath = join('plans', taskFile.epicLabel, taskId, 'execution.md');
    log(step, 'Committing execution report from local', { file: relativeExecPath });

    const localAddResult = await runCommand(['git', 'add', relativeExecPath], projectDir);
    if (!localAddResult.success) {
      logError(step, 'Failed to stage execution file locally', localAddResult.output);
    } else {
      const localCommitResult = await runCommand(
        ['git', 'commit', '-m', `docs: update execution report for ${taskId} [skip ci]`],
        projectDir,
      );
      if (localCommitResult.success) {
        log(step, 'Committed execution file locally', { output: localCommitResult.output });
        const localPushResult = await runCommand(
          ['git', 'push', 'origin', `HEAD:refs/heads/${branch}`],
          projectDir,
        );
        if (localPushResult.success) {
          log(step, 'Pushed execution file to remote', { branch });
        } else {
          logError(step, 'Failed to push execution file locally', localPushResult.output);
        }
      } else {
        logError(step, 'Failed to commit execution file locally', localCommitResult.output);
      }
    }
  } else {
    const taskDir = join(workDirectory, 'plans', taskFile.epicLabel, taskId);
    await ensureDir(taskDir);

    const execPath = join(taskDir, 'execution.md');

    const execContent = await renderTemplateFile('files/task-execution-active.md', {
      TASK_ID: taskId,
      START_DATE: startDate,
      CHANGES_MADE: result.response,
      SESSION_ID: result.sessionId,
      OPENCODE_URL: getOpenCodeConfig().serverUrl,
      WORKSPACE_PATH: btoa(workDirectory),
    });

    await Deno.writeTextFile(execPath, execContent);
    log(step, 'Wrote execution file', { path: execPath });

    const relativeExecPath = join('plans', taskFile.epicLabel, taskId, 'execution.md');
    log(step, 'Committing execution report', { file: relativeExecPath });

    const addResult = await runCommand(['git', 'add', relativeExecPath], projectDir);
    if (!addResult.success) {
      logError(step, 'Failed to stage execution file', addResult.output);
      Deno.exit(1);
    }

    const commitResult = await runCommand(
      ['git', 'commit', '-m', `docs: update execution report for ${taskId} [skip ci]`],
      projectDir,
    );
    if (!commitResult.success) {
      logError(step, 'Failed to commit execution file', commitResult.output);
      Deno.exit(1);
    }
    log(step, 'Committed execution file', { output: commitResult.output });

    const pushResult = await runCommand(
      ['git', 'push', 'origin', `HEAD:refs/heads/${branch}`],
      projectDir,
    );
    if (!pushResult.success) {
      logError(step, 'Failed to push execution file', pushResult.output);
      Deno.exit(1);
    }
    log(step, 'Pushed execution file to remote', { branch });
  }

  const noteContent = await renderTemplateFile('notes/mr-agent-output.md', {
    AGENT_TYPE: 'Task Execution Complete',
    AGENT_OUTPUT: result.response,
    SESSION_ID: result.sessionId,
    BLOCKED: false,
  });

  await gitlab.createMergeRequestNote(mrIid, noteContent);
  log(step, 'Posted completion note to MR', { mrIid });

  const mr = await gitlab.getMergeRequest(mrIid);
  const currentLabels = mr.labels as string[] || [];
  const newLabels = currentLabels
    .filter((l: string) => !l.startsWith('status::'))
    .concat(['status::completed']);

  await gitlab.updateMergeRequest(mrIid, { labels: newLabels });
  log(step, 'Updated MR status label to completed', { mrIid });

  log(step, 'Task execution completed', { sessionId: result.sessionId });
}

if (import.meta.main) {
  await runTaskExec();
}
