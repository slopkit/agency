#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

/**
 * Epic Create Tasks Script
 *
 * Called after epic-merge generates the epic plan. Reads the epic plan file
 * and creates planning branches and MRs for each task listed.
 *
 * This script is run by CI, not by the agent.
 */

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { loadEpicFile } from '../src/prompts.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { generateBranchName } from '../src/types.ts';
import { getProjectDir } from '../src/config.ts';

const args = parse(Deno.args, {
  string: ['epic-label'],
  default: { 'epic-label': '' },
});

function validateTaskId(
  taskId: string,
): { valid: boolean; number?: number; slug?: string; error?: string } {
  const match = taskId.match(/^TASK-(\d+)-(.+)$/);
  if (!match) {
    return { valid: false, error: `Invalid task ID format: ${taskId}. Expected TASK-XXX-slug` };
  }
  const number = parseInt(match[1], 10);
  const slug = match[2];
  if (isNaN(number) || number < 1) {
    return { valid: false, error: `Invalid task number: ${match[1]}` };
  }
  if (!slug || slug.length < 2) {
    return { valid: false, error: `Invalid task slug: ${slug}` };
  }
  return { valid: true, number, slug };
}

function validateEpicLabel(
  epicLabel: string,
): { valid: boolean; number?: number; slug?: string; error?: string } {
  const match = epicLabel.match(/^epic::(\d+)-(.+)$/);
  if (!match) {
    return {
      valid: false,
      error: `Invalid epic label format: ${epicLabel}. Expected epic::XXX-slug`,
    };
  }
  const number = parseInt(match[1], 10);
  const slug = match[2];
  if (isNaN(number) || number < 1) {
    return { valid: false, error: `Invalid epic number: ${match[1]}` };
  }
  if (!slug || slug.length < 2) {
    return { valid: false, error: `Invalid epic slug: ${slug}` };
  }
  return { valid: true, number, slug };
}

async function createTasksFromEpic() {
  console.log('='.repeat(60));
  console.log('EPIC CREATE TASKS');
  console.log('='.repeat(60));

  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();
  const epicLabelArg = args['epic-label'] as string;

  console.log(`Project directory: ${projectDir}`);
  console.log(`Epic label arg: ${epicLabelArg || '(not provided)'}`);

  let epicLabel = epicLabelArg;

  // If no label provided, scan for epic files
  if (!epicLabel) {
    console.log('\nNo epic label provided, scanning for epic files...');
    const plansDir = join(projectDir, 'plans');
    console.log(`Plans directory: ${plansDir}`);

    try {
      const dirEntries: string[] = [];
      for await (const entry of Deno.readDir(plansDir)) {
        dirEntries.push(entry.name);
        console.log(`  Found: ${entry.name} (isDir: ${entry.isDirectory})`);

        if (entry.isDirectory && entry.name.startsWith('epic::')) {
          const epicDir = join(plansDir, entry.name);
          console.log(`  Scanning epic directory: ${epicDir}`);

          for await (const file of Deno.readDir(epicDir)) {
            console.log(`    Found file: ${file.name}`);
            if (file.isFile && file.name.startsWith('EPIC-') && file.name.endsWith('.md')) {
              const match = file.name.match(/^EPIC-(\d+)-(.+)\.md$/);
              if (match) {
                epicLabel = `epic::${match[1]}-${match[2]}`;
                console.log(`    ✓ Found epic file: ${file.name} -> ${epicLabel}`);
                break;
              }
            }
          }
          if (epicLabel) break;
        }
      }

      if (!epicLabel) {
        console.log(`  No epic files found. Directory contents: ${dirEntries.join(', ')}`);
      }
    } catch (e) {
      console.error(`Error scanning for epics: ${(e as Error).message}`);
      Deno.exit(1);
    }
  }

  if (!epicLabel) {
    console.error('\nERROR: No epic label found');
    Deno.exit(1);
  }

  console.log(`\nProcessing epic: ${epicLabel}`);

  // Validate epic label
  const epicValidation = validateEpicLabel(epicLabel);
  if (!epicValidation.valid) {
    console.error(`ERROR: ${epicValidation.error}`);
    Deno.exit(1);
  }

  // Load epic file to get tasks
  console.log('\nLoading epic file...');
  let epicData;
  try {
    epicData = await loadEpicFile(epicLabel);
    console.log('✓ Epic file loaded');
    console.log(`Frontmatter: ${JSON.stringify(epicData.frontmatter, null, 2)}`);
  } catch (e) {
    console.error(`ERROR loading epic file: ${(e as Error).message}`);
    Deno.exit(1);
  }

  const tasks = (epicData.frontmatter.tasks as string[]) || [];
  console.log(`\nFound ${tasks.length} task(s) in epic:`);
  tasks.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));

  if (tasks.length === 0) {
    console.log('\nNo tasks to create');
    return;
  }

  const epicDirName = epicLabel.replace(/^epic::/, '');
  const createdBranches: string[] = [];
  const createdMrs: string[] = [];
  const errors: string[] = [];

  for (const taskId of tasks) {
    console.log(`\n${'='.repeat(40)}`);
    console.log(`Processing: ${taskId}`);
    console.log('='.repeat(40));

    // Validate task ID
    const taskValidation = validateTaskId(taskId);
    if (!taskValidation.valid) {
      console.log(`  ✗ ${taskValidation.error}`);
      errors.push(taskValidation.error!);
      continue;
    }

    const { number: taskNumber, slug: taskSlug } = taskValidation;
    const branchName = generateBranchName('plan', 'task', taskNumber!, taskSlug!);
    const taskTitle = taskSlug!.replace(/-/g, ' ');

    console.log(`  Task number: ${taskNumber}`);
    console.log(`  Task slug: ${taskSlug}`);
    console.log(`  Task title: ${taskTitle}`);
    console.log(`  Branch name: ${branchName}`);

    // Validate branch name
    if (!branchName.match(/^plan\/TASK-\d+-[a-z0-9-]+$/)) {
      const error = `Invalid branch name format: ${branchName}`;
      console.log(`  ✗ ${error}`);
      errors.push(error);
      continue;
    }

    // Create branch
    console.log(`  Creating branch...`);
    try {
      await gitlab.createBranch(branchName, 'main');
      console.log(`  ✓ Created branch: ${branchName}`);
      createdBranches.push(branchName);
    } catch (e) {
      const error = (e as Error).message;
      if (error.includes('already exists')) {
        console.log(`  Branch already exists: ${branchName}`);
        createdBranches.push(branchName);
      } else {
        console.log(`  ✗ Error creating branch: ${error}`);
        errors.push(`Branch creation failed for ${taskId}: ${error}`);
        continue;
      }
    }

    // Create task plan file on the branch
    const planPath = `plans/${epicDirName}/${taskId}/plan.md`;
    console.log(`  Plan file path: ${planPath}`);

    // Validate plan path
    if (!planPath.match(/^plans\/epic::\d+-[a-z0-9-]+\/TASK-\d+-[a-z0-9-]+\/plan\.md$/)) {
      const error = `Invalid plan path format: ${planPath}`;
      console.log(`  ✗ ${error}`);
      errors.push(error);
      continue;
    }

    const planContent = `---
id: ${taskId}
title: ${taskTitle}
epic: ${epicLabel}
status: pending
depends_on: []
---

# Task: ${taskTitle}

## Description

TODO: Define detailed description during task planning phase.

## Acceptance Criteria

- [ ] Define acceptance criteria

## Implementation Notes

Task created from epic: ${epicLabel}
Created at: ${new Date().toISOString()}
`;

    console.log(`  Creating plan file...`);
    try {
      await gitlab.createFile(planPath, planContent, {
        message: `Create planning for ${taskId}`,
        branch: branchName,
      });
      console.log(`  ✓ Created plan file: ${planPath}`);
    } catch (e) {
      const error = (e as Error).message;
      if (error.includes('already exists')) {
        console.log(`  Plan file already exists: ${planPath}`);
      } else {
        console.log(`  ✗ Error creating plan file: ${error}`);
        errors.push(`Plan file creation failed for ${taskId}: ${error}`);
      }
    }

    // Create planning MR (triggers task-plan CI job)
    console.log(`  Creating planning MR...`);
    const mrTitle = `${taskId}: Planning`;
    const mrDescription = `## Task: ${taskId}

**Epic:** \`${epicLabel}\`
**Branch:** \`${branchName}\`

This MR is for task planning. The agent will generate a detailed plan.

### Checklist
- [ ] Plan reviewed
- [ ] Acceptance criteria defined
- [ ] Ready for implementation
`;

    try {
      const mr = await gitlab.createMergeRequest({
        source_branch: branchName,
        target_branch: 'main',
        title: mrTitle,
        description: mrDescription,
        labels: [epicLabel, 'status::planning'],
      });
      console.log(`  ✓ Created MR: !${mr.iid} - ${mr.web_url}`);
      createdMrs.push(mr.web_url);
    } catch (e) {
      const error = (e as Error).message;
      if (error.includes('already exists')) {
        console.log(`  MR already exists for branch: ${branchName}`);
      } else {
        console.log(`  ✗ Error creating MR: ${error}`);
        errors.push(`MR creation failed for ${taskId}: ${error}`);
      }
    }
  }

  // Summary
  console.log(`\n${'='.repeat(60)}`);
  console.log('SUMMARY');
  console.log('='.repeat(60));
  console.log(`Epic: ${epicLabel}`);
  console.log(`Tasks processed: ${tasks.length}`);
  console.log(`Branches created: ${createdBranches.length}`);
  console.log(`MRs created: ${createdMrs.length}`);
  console.log(`Errors: ${errors.length}`);

  if (errors.length > 0) {
    console.log('\nErrors:');
    errors.forEach((e, i) => console.log(`  ${i + 1}. ${e}`));
  }

  if (createdBranches.length > 0) {
    console.log('\nBranches:');
    createdBranches.forEach((b) => console.log(`  - ${b}`));
  }

  if (createdMrs.length > 0) {
    console.log('\nMerge Requests:');
    createdMrs.forEach((mr) => console.log(`  - ${mr}`));
  }

  // Write summary for CI
  const summary = {
    epic: epicLabel,
    tasks,
    branches: createdBranches,
    mergeRequests: createdMrs,
    errors,
    timestamp: new Date().toISOString(),
  };

  const summaryPath = join(projectDir, 'artifacts', 'epic-tasks-created.json');
  try {
    await ensureDir(join(projectDir, 'artifacts'));
    await Deno.writeTextFile(summaryPath, JSON.stringify(summary, null, 2));
    console.log(`\nSummary written to: ${summaryPath}`);
  } catch (e) {
    console.log(`\nWarning: Could not write summary file: ${(e as Error).message}`);
  }

  if (errors.length > 0 && createdBranches.length === 0) {
    console.error('\nFATAL: No branches were created');
    Deno.exit(1);
  }

  console.log('\n✓ Epic create tasks completed');
}

if (import.meta.main) {
  await createTasksFromEpic();
}
