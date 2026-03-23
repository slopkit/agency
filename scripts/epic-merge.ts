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
import { buildPrompt, loadEpicFile, serializeFrontmatter } from '../src/prompts.ts';
import { getMergeRequestIid, getProjectDir, loadConfig } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { formatEpicLabel, parseBranchName } from '../src/types.ts';

interface StructuredTask {
  id: string;
  name: string;
  description: string;
  acceptance_criteria: string[];
  depends_on: string[];
}

interface StructuredEpicResponse {
  overview: string;
  tasks: StructuredTask[];
  dependencies: string;
  risks: string[];
  questions: string[];
}

function parseStructuredResponse(response: string): StructuredEpicResponse | null {
  try {
    const trimmed = response.trim();
    if (trimmed.startsWith('```json')) {
      return JSON.parse(trimmed.slice(7).replace(/```$/, ''));
    } else if (trimmed.startsWith('```')) {
      return JSON.parse(trimmed.slice(3).replace(/```$/, ''));
    }
    return JSON.parse(trimmed);
  } catch (_e) {
    console.error('Failed to parse structured response:', (e as Error).message);
    return null;
  }
}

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
  } catch (_e) {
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
    format: {
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: {
          overview: {
            type: 'string',
            description: 'Refined description of what this epic accomplishes and why it matters',
          },
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Task ID in format TASK-XXX-slug' },
                name: { type: 'string', description: 'Task name' },
                description: { type: 'string', description: 'What needs to be done' },
                acceptance_criteria: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'List of acceptance criteria',
                },
                depends_on: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'List of task IDs this depends on',
                },
              },
              required: ['id', 'name', 'description'],
            },
            description: 'List of tasks for this epic',
          },
          dependencies: { type: 'string', description: 'Dependency diagram in text form' },
          risks: {
            type: 'array',
            items: { type: 'string' },
            description: 'Potential blockers or challenges',
          },
          questions: {
            type: 'array',
            items: { type: 'string' },
            description: 'Any clarifications needed from stakeholders',
          },
        },
        required: ['overview', 'tasks'],
      },
      retryCount: 3,
    },
  });

  console.log('\nAgent response:');
  console.log(result.response);

  const structured = parseStructuredResponse(result.response);

  if (structured && structured.tasks && structured.tasks.length > 0) {
    console.log('\nExtracted tasks from structured response:');
    const taskIds = structured.tasks.map((t) => t.id);
    taskIds.forEach((id, i) => console.log(`  ${i + 1}. ${id}: ${structured.tasks[i].name}`));

    let epicData;
    try {
      epicData = await loadEpicFile(epicLabel);
    } catch (_e) {
      const newEpicContent = `---
id: ${`EPIC-${String(epicNumber).padStart(3, '0')}`}
title: ${epicLabel}
label: ${epicLabel}
tasks:
${taskIds.map((id) => `  - ${id}`).join('\n')}
status: pending
created: ${new Date().toISOString()}
---

# Epic: ${epicLabel}

${structured.overview}
`;
      const epicDir = join(projectDir, 'plans', epicLabel);
      await ensureDir(epicDir);
      const epicFilePath = join(epicDir, `${epicLabel.replace(/^epic::/, '')}.md`);
      await Deno.writeTextFile(epicFilePath, newEpicContent);
      console.log(`\n✓ Created epic file with ${taskIds.length} tasks`);

      console.log(`\n✓ Epic plan generated for ${epicLabel}`);
      console.log(`Tasks in epic: ${taskIds.length}`);
      console.log('CI will create branches and MRs for each task.');
      return;
    }

    epicData.frontmatter.tasks = taskIds;
    const updatedEpicContent = serializeFrontmatter(epicData.frontmatter, epicData.content);
    const epicDir = join(projectDir, 'plans', epicLabel);
    await ensureDir(epicDir);
    const epicFilePath = join(epicDir, `${epicLabel.replace(/^epic::/, '')}.md`);
    await Deno.writeTextFile(epicFilePath, updatedEpicContent);
    console.log(`\n✓ Updated epic file with ${taskIds.length} tasks`);

    console.log(`\n✓ Epic plan generated for ${epicLabel}`);
    console.log(`Tasks in epic: ${taskIds.length}`);
    console.log('CI will create branches and MRs for each task.');
  } else {
    console.log('\nFailed to parse structured response or no tasks found');
    console.log(`\n✓ Epic plan generated for ${epicLabel}`);
    console.log(`Tasks in epic: ${existingTasks.length}`);
    console.log('CI will create branches and MRs for each task.');
  }
}

if (import.meta.main) {
  await runEpicMerge();
}
