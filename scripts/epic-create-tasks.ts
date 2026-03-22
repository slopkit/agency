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
import { loadEpicFile } from '../src/prompts.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { generateBranchName } from '../src/types.ts';

const args = parse(Deno.args, {
  string: ['epic-label'],
  default: { 'epic-label': '' },
});

async function createTasksFromEpic() {
  const gitlab = createGitLabClient();
  const epicLabelArg = args['epic-label'] as string;

  let epicLabel = epicLabelArg;

  // If no label provided, scan for epic files
  if (!epicLabel) {
    console.log('No epic label provided, scanning for epic files...');
    const plansDir = '/gitlab-agency/plans';
    try {
      for await (const entry of Deno.readDir(plansDir)) {
        if (entry.isDirectory && entry.name.startsWith('epic::')) {
          for await (const file of Deno.readDir(`${plansDir}/${entry.name}`)) {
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
    } catch (e) {
      console.error(`Error scanning for epics: ${(e as Error).message}`);
      Deno.exit(1);
    }
  }

  if (!epicLabel) {
    console.error('No epic label found');
    Deno.exit(1);
  }

  console.log(`Processing epic: ${epicLabel}`);

  // Load epic file to get tasks
  const epicData = await loadEpicFile(epicLabel);
  const tasks = (epicData.frontmatter.tasks as string[]) || [];

  console.log(`Found ${tasks.length} task(s) in epic`);

  if (tasks.length === 0) {
    console.log('No tasks to create');
    return;
  }

  const epicDirName = epicLabel.replace(/^epic::/, '');
  const createdBranches: string[] = [];
  const createdMrs: string[] = [];

  for (const taskId of tasks) {
    const taskMatch = taskId.match(/^TASK-(\d+)-(.+)$/);
    if (!taskMatch) {
      console.log(`  Skipping invalid task ID: ${taskId}`);
      continue;
    }

    const taskNumber = parseInt(taskMatch[1], 10);
    const taskSlug = taskMatch[2];
    const branchName = generateBranchName('plan', 'task', taskNumber, taskSlug);

    console.log(`\nProcessing ${taskId}: ${branchName}`);

    // Create branch
    try {
      await gitlab.createBranch(branchName, 'main');
      console.log(`  ✓ Created branch: ${branchName}`);
      createdBranches.push(branchName);
    } catch (e) {
      const error = (e as Error).message;
      if (error.includes('already exists')) {
        console.log(`  Branch already exists: ${branchName}`);
      } else {
        console.log(`  Error creating branch: ${error}`);
        continue;
      }
    }

    // Create task plan file on the branch
    const taskTitle = taskSlug.replace(/-/g, ' ');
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

This MR is for task planning. The agent will generate a detailed plan.

- [ ] Plan reviewed
- [ ] Acceptance criteria defined
- [ ] Ready for implementation
`,
        labels: [epicLabel, 'status::planning'],
      });
      console.log(`  ✓ Created MR: ${mr.web_url}`);
      createdMrs.push(mr.web_url);
    } catch (e) {
      console.log(`  Note: MR may already exist: ${(e as Error).message}`);
    }
  }

  console.log(`\n${'='.repeat(60)}`);
  console.log(`Created ${createdBranches.length} branches and ${createdMrs.length} planning MRs`);
  console.log('='.repeat(60));

  // Write summary for CI
  const summary = {
    epic: epicLabel,
    tasks: tasks,
    branches: createdBranches,
    mergeRequests: createdMrs,
  };

  const summaryPath = '/gitlab-agency/artifacts/epic-tasks-created.json';
  try {
    await Deno.writeTextFile(summaryPath, JSON.stringify(summary, null, 2));
    console.log(`Summary written to ${summaryPath}`);
  } catch {
    console.log('Could not write summary file');
  }
}

if (import.meta.main) {
  await createTasksFromEpic();
}
