#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

/**
 * Epic Merge Script
 *
 * Called when an epic is merged. Creates task branches and MRs
 * for each task defined in the epic, triggering the task planning workflow.
 *
 * Works on both MR events (with --mr-iid) and push events (scans for epic files).
 */

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { loadEpicFile } from '../src/prompts.ts';
import { getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import {
  formatEpicLabel,
  formatTaskId,
  generateBranchName,
  parseBranchName,
} from '../src/types.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'epic-label'],
  default: { 'mr-iid': '', 'epic-label': '' },
});

async function runEpicMerge() {
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIidArg = args['mr-iid'] as string;
  const epicLabelArg = args['epic-label'] as string;

  let epicLabel: string | null = null;
  let epicDescription = '';

  // Try to get MR IID from args or environment
  const mrIid = mrIidArg ? parseInt(mrIidArg, 10) : getMergeRequestIid();

  if (mrIid && !isNaN(mrIid)) {
    // MR event - get epic info from MR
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
    epicLabel = formatEpicLabel(epicNumber, epicSlug);
    epicDescription = mr.description || '';
  } else if (epicLabelArg) {
    // Push event with explicit epic label
    console.log(`Processing epic from label: ${epicLabelArg}`);
    epicLabel = epicLabelArg;
  } else {
    // Push event - scan for epic files
    console.log('Push event detected, scanning for epic files...');
    const plansDir = join(projectDir, 'plans');
    try {
      for await (const entry of Deno.readDir(plansDir)) {
        if (entry.isDirectory && entry.name.startsWith('epic::')) {
          const epicDir = join(plansDir, entry.name);
          for await (const file of Deno.readDir(epicDir)) {
            if (file.isFile && file.name.startsWith('EPIC-') && file.name.endsWith('.md')) {
              const match = file.name.match(/^EPIC-(\d+)-(.+)\.md$/);
              if (match) {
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
      console.error('No plans directory found');
      Deno.exit(1);
    }
  }

  if (!epicLabel) {
    console.error('No epic label found');
    Deno.exit(1);
  }

  console.log(`Epic label: ${epicLabel}`);

  // Load epic file to get tasks
  let tasks: string[] = [];
  try {
    const epicData = await loadEpicFile(epicLabel);
    tasks = (epicData.frontmatter.tasks as string[]) || [];
    epicDescription = epicDescription || (epicData.frontmatter.description as string) || '';
    console.log(`Found ${tasks.length} task(s) in epic`);
  } catch (e) {
    console.log(`Note: Could not load epic file: ${(e as Error).message}`);
    console.log('No tasks to create');
    return;
  }

  if (tasks.length === 0) {
    console.log('No tasks defined in epic. Tasks can be created manually.');
    return;
  }

  // Create planning branches and MRs for each task
  const epicDirName = epicLabel.replace(/^epic::/, '');
  const createdMrUrls: string[] = [];

  for (const taskId of tasks) {
    const taskMatch = taskId.match(/^TASK-(\d+)-(.+)$/);
    if (!taskMatch) {
      console.log(`  Skipping invalid task ID: ${taskId}`);
      continue;
    }

    const taskNumber = parseInt(taskMatch[1], 10);
    const taskSlug = taskMatch[2];
    const branchName = generateBranchName('plan', 'task', taskNumber, taskSlug);

    console.log(`\nCreating planning branch for ${taskId}: ${branchName}`);

    // Create branch
    try {
      await gitlab.createBranch(branchName, 'main');
      console.log(`  ✓ Created branch: ${branchName}`);
    } catch (e) {
      console.log(`  Note: Branch may already exist: ${(e as Error).message}`);
    }

    // Create task plan file
    const taskDir = join(projectDir, 'plans', epicDirName, taskId);
    await ensureDir(taskDir);

    const taskTitle = taskSlug.replace(/-/g, ' ');
    const planContent = `---
id: ${taskId}
title: ${taskTitle}
epic: ${epicLabel}
status: planning
depends_on: []
---

# Task: ${taskTitle}

## Description

${epicDescription ? `Part of: ${epicDescription}` : 'TODO: Define task description'}

## Acceptance Criteria

- [ ] Define acceptance criteria

## Implementation Notes

This task was created from epic merge. Planning is in progress.
`;

    const planPath = `plans/${epicDirName}/${taskId}/plan.md`;

    try {
      await gitlab.createFile(planPath, planContent, {
        message: `Create planning for ${taskId}`,
        branch: branchName,
      });
      console.log(`  ✓ Created plan file: ${planPath}`);
    } catch (e) {
      console.log(`  Note: File may already exist: ${(e as Error).message}`);
    }

    // Create planning MR (triggers task-plan CI job)
    try {
      const mr = await gitlab.createMergeRequest({
        source_branch: branchName,
        target_branch: 'main',
        title: `${taskId}: Planning`,
        description: `## Task: ${taskId}

**Epic:** \`${epicLabel}\`

Planning task created from epic merge.
`,
        labels: [epicLabel, 'status::planning'],
      });
      console.log(`  ✓ Created MR: ${mr.web_url}`);
      createdMrUrls.push(mr.web_url);
    } catch (e) {
      console.log(`  Note: MR may already exist: ${(e as Error).message}`);
    }
  }

  console.log(`\n✓ Epic merge processed: ${createdMrUrls.length} planning MR(s) created`);
  console.log('Task planning will proceed via CI pipeline');
}

if (import.meta.main) {
  await runEpicMerge();
}
