#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { runAgent } from '../src/agent.ts';
import { prompts } from '../src/prompts.ts';
import { getGitLabConfig, getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { formatEpicLabel, parseBranchName } from '../src/types.ts';

const args = parse(Deno.args, {
  string: ['mr-iid'],
  default: { 'mr-iid': '' },
});

async function runEpicCreate() {
  const config = await loadConfig();
  const gitlab = createGitLabClient(getGitLabConfig());

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();

  console.log(`Processing epic MR: !${mrIid}`);

  const mr = await gitlab.getMergeRequest(mrIid);
  const branchInfo = parseBranchName(mr.source_branch);

  if (!branchInfo || branchInfo.entityType !== 'epic') {
    console.error('Invalid epic branch name:', mr.source_branch);
    Deno.exit(1);
  }

  console.log(`Epic: ${branchInfo.id}`);
  console.log(`Branch type: ${branchInfo.type}`);

  const projectDir = getProjectDir();
  const plansDir = join(projectDir, 'plans');

  const match = mr.title.match(/EPIC-(\d+)[-:]\s*(.+)/);
  const epicNumber = match ? parseInt(match[1], 10) : extractNumberFromBranch(mr.source_branch);
  const epicSlug = match
    ? match[2].trim().toLowerCase().replace(/\s+/g, '-')
    : extractSlugFromBranch(mr.source_branch);

  const epicLabel = formatEpicLabel(epicNumber, epicSlug);
  const epicDirName = epicLabel.replace(/^epic::/, '');
  const epicDir = join(plansDir, epicDirName);

  await ensureDir(epicDir);

  const _epicFileName = `EPIC-${String(epicNumber).padStart(3, '0')}-${epicSlug}.md`;

  const prompt = await prompts.buildPrompt('epic-plan', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    epic: {
      id: `EPIC-${String(epicNumber).padStart(3, '0')}`,
      title: mr.title.replace(/^EPIC-\d+[-:]\s*/, ''),
      label: epicLabel,
      description: mr.description,
      tasks: [],
    },
  });

  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);

  const tempPromptPath = join(artifactsDir, `epic-plan-${mrIid}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);

  console.log('Running epic planning agent...');

  const result = await runAgent({
    promptFile: tempPromptPath,
    model: config.opencode.model,
    provider: config.opencode.provider,
    directory: projectDir,
  });

  await gitlab.createMergeRequestNote(mrIid, `## Epic Planning Agent Output\n\n${result.response}`);

  console.log('Epic planning complete.');
}

function extractNumberFromBranch(branch: string): number {
  const match = branch.match(/EPIC-(\d+)/);
  return match ? parseInt(match[1], 10) : 1;
}

function extractSlugFromBranch(branch: string): string {
  const match = branch.match(/EPIC-\d+-(.+)$/);
  return match ? match[1] : 'unnamed';
}

if (import.meta.main) {
  await runEpicCreate();
}
