#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

/**
 * Epic Merge Script
 *
 * Called when an epic MR is merged. Validates the epic file exists
 * and logs that the epic has been established.
 *
 * Tasks are created separately via the planning workflow.
 */

import { parse } from '@std/flags';
import { loadEpicFile } from '../src/prompts.ts';
import { getMergeRequestIid } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { formatEpicLabel, parseBranchName } from '../src/types.ts';

const args = parse(Deno.args, {
  string: ['mr-iid'],
  default: { 'mr-iid': '' },
});

async function runEpicMerge() {
  const gitlab = createGitLabClient();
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

  console.log(`Epic label: ${epicLabel}`);

  try {
    const epicData = await loadEpicFile(epicLabel);
    const tasks = (epicData.frontmatter.tasks as string[]) || [];
    console.log(`Epic file found with ${tasks.length} task(s) defined`);
    console.log('Tasks can be planned individually via the planning workflow');
  } catch (e) {
    console.log(`Note: Could not load epic file: ${(e as Error).message}`);
  }

  console.log('✓ Epic merge processed successfully');
}

if (import.meta.main) {
  await runEpicMerge();
}
