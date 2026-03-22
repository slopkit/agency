#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { runAgent } from '../src/agent.ts';
import { buildPrompt, loadEpicFile } from '../src/prompts.ts';
import { getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import {
  formatEpicLabel,
  formatTaskId,
  generateBranchName,
  parseBranchName,
} from '../src/types.ts';
import { formatDate, renderTemplateFile } from '../src/templates.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'epic-label'],
  default: { 'mr-iid': '', 'epic-label': '' },
});

async function runEpicMerge() {
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const epicLabelArg = args['epic-label'] as string;

  let epicNumber = 1;
  let epicSlug = 'unnamed';
  let epicLabel = epicLabelArg;

  if (mrIid) {
    console.log(`Processing epic merge for MR: !${mrIid}`);
    const mr = await gitlab.getMergeRequest(mrIid);
    const branchInfo = parseBranchName(mr.source_branch);

    if (!branchInfo || branchInfo.entityType !== 'epic') {
      console.error('Invalid epic branch name:', mr.source_branch);
      Deno.exit(1);
    }

    console.log(`Epic merged: ${branchInfo.id}`);

    const match = mr.source_branch.match(/^plan\/EPIC-(\d+)-(.+)$/);
    epicNumber = match ? parseInt(match[1], 10) : 1;
    epicSlug = match ? match[2] : 'unnamed';
    epicLabel = formatEpicLabel(epicNumber, epicSlug);
  } else if (epicLabelArg) {
    // Handle push events where epic-label is provided
    console.log(`Processing epic from label: ${epicLabelArg}`);
    const match = epicLabelArg.match(/epic::(\d+)-(.+)$/);
    if (match) {
      epicNumber = parseInt(match[1], 10);
      epicSlug = match[2];
    }
  } else {
    // Scan for epic files in plans directory
    console.log('No MR or epic label specified, scanning for epic files...');
    const plansDir = join(projectDir, 'plans');
    try {
      for await (const entry of Deno.readDir(plansDir)) {
        if (entry.isDirectory && entry.name.startsWith('epic::')) {
          const epicDir = join(plansDir, entry.name);
          for await (const file of Deno.readDir(epicDir)) {
            if (file.isFile && file.name.startsWith('EPIC-') && file.name.endsWith('.md')) {
              const match = file.name.match(/^EPIC-(\d+)-(.+)\.md$/);
              if (match) {
                epicNumber = parseInt(match[1], 10);
                epicSlug = match[2];
                epicLabel = `epic::${match[1]}-${match[2]}`;
                console.log(`Found epic: ${epicLabel}`);
                break;
              }
            }
          }
          if (epicLabel) break;
        }
      }
    } catch {
      console.error('No epic files found in plans directory');
      Deno.exit(1);
    }
  }

  if (!epicLabel) {
    console.error('No epic label found');
    Deno.exit(1);
  }

  const epicData = await loadEpicFile(epicLabel);
  const tasks = (epicData.frontmatter.tasks as string[]) || [];
  const epicDescription = (epicData.frontmatter.description as string) || epicData.content || '';

  console.log(`Found ${tasks.length} tasks in epic`);

  if (tasks.length === 0) {
    console.log('No tasks found in epic. Creating first task...');
    await createFirstTask(gitlab, projectDir, config, epicLabel, epicNumber, epicDescription);
    return;
  }

  const firstTask = tasks[0];
  console.log(`Creating MR for first task: ${firstTask}`);

  await createTaskPlanMR(gitlab, projectDir, config, epicLabel, firstTask, epicDescription);
}

async function createFirstTask(
  gitlab: ReturnType<typeof createGitLabClient>,
  projectDir: string,
  config: Awaited<ReturnType<typeof loadConfig>>,
  epicLabel: string,
  epicNumber: number,
  epicDescription: string,
) {
  const taskNumber = 1;
  const taskSlug = 'initial-setup';
  const taskId = formatTaskId(taskNumber, taskSlug);
  const branchName = generateBranchName('plan', 'task', taskNumber, taskSlug);

  console.log(`Creating branch: ${branchName}`);

  const epicDirName = epicLabel.replace(/^epic::/, '');
  const epicSlug = epicDirName;
  const taskDir = join(projectDir, 'plans', epicDirName, taskId);
  await ensureDir(taskDir);

  const prompt = await buildPrompt('task-create', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    epic: {
      id: `EPIC-${String(epicNumber).padStart(3, '0')}`,
      title: epicLabel,
      label: epicLabel,
      description: epicDescription,
      tasks: [],
    },
    task: {
      id: taskId,
      title: 'Initial Setup',
      epic: epicSlug,
      description: 'Set up the initial project structure and configuration.',
      depends_on: [],
    },
  });

  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);

  const tempPromptPath = join(artifactsDir, `task-create-${taskId}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);

  const result = await runAgent({
    promptFile: tempPromptPath,
    model: config.opencode.model,
    provider: config.opencode.provider,
    directory: projectDir,
  });

  const epicFilename = `EPIC-${String(epicNumber).padStart(3, '0')}-${
    epicLabel.replace(/^epic::\d+-/, '')
  }.md`;
  const createdDate = formatDate();

  const planContent = await renderTemplateFile('files/task-plan-initial.md', {
    TASK_ID: taskId,
    TASK_TITLE: 'Initial Setup',
    EPIC_LABEL: epicLabel,
    EPIC_SLUG: epicSlug,
    EPIC_FILENAME: epicFilename,
    TASK_DEPENDS_ON: '',
    CREATED_DATE: createdDate,
    TASK_DESCRIPTION: 'Set up the initial project structure and configuration.',
    ACCEPTANCE_CRITERIA: [
      'Project structure is initialized',
      'Dependencies are installed',
      'Development environment is configured',
    ],
    IMPLEMENTATION_NOTES: result.response,
    MR_LINK: '',
  });

  const planPath = join(taskDir, 'plan.md');
  await Deno.writeTextFile(planPath, planContent);

  await gitlab.createBranch(branchName, 'master');

  await gitlab.createFile(
    `plans/${epicDirName}/${taskId}/plan.md`,
    planContent,
    {
      message: `Create task ${taskId}: Initial Setup`,
      branch: branchName,
    },
  );

  const mrResult = await gitlab.createMergeRequest({
    source_branch: branchName,
    target_branch: 'master',
    title: `${taskId}: Initial Setup`,
    description: `## Task: Initial Setup\n\n**Epic:** \`${epicSlug}\`\n\n${result.response}`,
    labels: [epicLabel, 'status::planning'],
  });

  console.log(`Created MR: ${mrResult.web_url}`);
}

async function createTaskPlanMR(
  _gitlab: ReturnType<typeof createGitLabClient>,
  projectDir: string,
  config: Awaited<ReturnType<typeof loadConfig>>,
  epicLabel: string,
  taskId: string,
  context: string,
) {
  const match = taskId.match(/^TASK-(\d+)-(.+)$/);
  if (!match) {
    throw new Error(`Invalid task ID: ${taskId}`);
  }

  const _taskNumber = parseInt(match[1], 10);
  const _taskSlug = match[2];

  console.log(`Creating task plan MR: ${taskId}`);

  const epicSlug = epicLabel.replace(/^epic::/, '');
  const prompt = await buildPrompt('task-plan', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    sessionContext: context,
    task: {
      id: taskId,
      title: taskId.replace(/-/g, ' ').replace(/^TASK-\d+/, '').trim(),
      epic: epicSlug,
      description: '',
      depends_on: [],
    },
  });

  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);

  const tempPromptPath = join(artifactsDir, `task-plan-${taskId}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);

  const result = await runAgent({
    promptFile: tempPromptPath,
    model: config.opencode.model,
    provider: config.opencode.provider,
    directory: projectDir,
  });

  console.log('Task plan generated!');
  console.log(result.response);
}

if (import.meta.main) {
  await runEpicMerge();
}
