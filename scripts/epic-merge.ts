#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

/**
 * Epic Merge Script
 *
 * Called when an epic is merged. Runs the agent to generate the epic plan file
 * with a list of tasks. The tasks are then processed by CI to create branches/MRs.
 *
 * The agent does NOT create branches or MRs - it only generates the plan.
 */

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { runAgent } from '../src/agent.ts';
import { buildPrompt, loadEpicFile } from '../src/prompts.ts';
import { getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { formatEpicLabel, parseBranchName } from '../src/types.ts';

const args = parse(Deno.args, {
  string: ['mr-iid'],
  default: { 'mr-iid': '' },
});

async function runEpicMerge() {
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();

  console.log(`Processing epic merge for MR: !${mrIid}`);

  const mr = await gitlab.getMergeRequest(mrIid);
  const branchInfo = parseBranchName(mr.source_branch);

  if (!branchInfo || branchInfo.entityType !== 'epic') {
    console.error('Invalid epic branch name:', mr.source_branch);
    Deno.exit(1);
  }

  console.log(`Epic merged: ${branchInfo.id}`);

  const match = mr.source_branch.match(/^plan\/EPIC-(\d+)-(.+)$/);
  const epicNumber = match ? parseInt(match[1], 10) : 1;
  const epicSlug = match ? match[2] : 'unnamed';
  const epicLabel = formatEpicLabel(epicNumber, epicSlug);
  const epicDirName = epicLabel.replace(/^epic::/, '');

  console.log(`Epic label: ${epicLabel}`);

  // Load existing epic file
  let existingTasks: string[] = [];
  let epicContent = '';
  try {
    const epicData = await loadEpicFile(epicLabel);
    existingTasks = (epicData.frontmatter.tasks as string[]) || [];
    epicContent = epicData.content;
    console.log(`Found ${existingTasks.length} existing task(s) in epic`);
  } catch (e) {
    console.log(`Note: Could not load epic file: ${(e as Error).message}`);
  }

  // Run agent to generate/update epic plan with task breakdown
  console.log('\nRunning agent to generate epic plan...');

  const prompt = await buildPrompt('epic-plan', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    epic: {
      id: `EPIC-${String(epicNumber).padStart(3, '0')}`,
      title: epicLabel,
      label: epicLabel,
      description: mr.description || epicContent,
      tasks: existingTasks,
    },
  });

  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);

  const tempPromptPath = join(artifactsDir, `epic-plan-${epicDirName}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);

  const result = await runAgent({
    promptFile: tempPromptPath,
    model: config.opencode.model,
    provider: config.opencode.provider,
    directory: projectDir,
  });

  console.log('\nAgent response:');
  console.log(result.response);

  // Update the epic file with the agent's response
  // The agent should have parsed tasks into the frontmatter or the response should contain them
  // For now, we keep the existing tasks from the frontmatter
  console.log(`\n✓ Epic plan generated for ${epicLabel}`);
  console.log(`Tasks in epic: ${existingTasks.length}`);
  console.log('CI will create branches and MRs for each task.');
}

if (import.meta.main) {
  await runEpicMerge();
}
