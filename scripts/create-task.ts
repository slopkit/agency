#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { createGitLabClient } from '../src/gitlab.ts';
import { formatDate } from '../src/templates.ts';

const args = parse(Deno.args, {
  string: ['title', 'epic', 'description'],
  boolean: ['yes'],
  default: {
    title: '',
    epic: '',
    description: '',
    yes: false,
  },
});

function generateSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, 40);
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

async function getNextTaskId(): Promise<number> {
  const gitlab = createGitLabClient();
  
  const mrs = await gitlab.listMergeRequests({ state: 'all', per_page: 1, order_by: 'created_at', sort: 'desc' });
  
  if (mrs.length === 0) {
    return 1;
  }
  
  const latestIid = mrs[0].iid as number;
  return latestIid + 1;
}

async function createTask() {
  const step = 'create-task';
  
  let title = args.title;
  let epic = args.epic;
  let description = args.description;
  
  if (!title) {
    console.log('\n=== Create New Task ===\n');
    console.log('What is the task title?');
    const buf = new Uint8Array(1024);
    const n = await Deno.stdin.read(buf);
    if (n) {
      title = new TextDecoder().decode(buf.subarray(0, n)).trim();
    }
  }
  
  if (!title) {
    console.error('ERROR: Task title is required');
    Deno.exit(1);
  }
  
  if (!epic) {
    console.log('\nWhat epic does this task belong to? (e.g., "001-user-auth")');
    const buf = new Uint8Array(1024);
    const n = await Deno.stdin.read(buf);
    if (n) {
      epic = new TextDecoder().decode(buf.subarray(0, n)).trim();
    }
  }
  
  if (!epic) {
    console.error('ERROR: Epic is required');
    Deno.exit(1);
  }
  
  const epicLabel = epic.startsWith('epic::') ? epic : `epic::${epic}`;
  const epicSlug = epic.replace(/^epic::/, '');
  
  const taskNum = await getNextTaskId();
  const taskId = `TASK-${String(taskNum).padStart(3, '0')}`;
  const slug = generateSlug(title);
  const taskSlug = `${taskId}-${slug}`;
  
  const branchName = `plan/${taskSlug}`;
  const planDir = join('plans', epicLabel, taskSlug);
  const planPath = join(planDir, 'plan.md');
  
  console.log('\n=== Task Summary ===\n');
  console.log(`Task ID:    ${taskId}`);
  console.log(`Title:      ${title}`);
  console.log(`Epic:       ${epicLabel}`);
  console.log(`Branch:     ${branchName}`);
  console.log(`Plan file:  ${planPath}`);
  console.log('');
  
  if (!args.yes) {
    console.log('Create this task? [y/N]');
    const buf = new Uint8Array(16);
    const n = await Deno.stdin.read(buf);
    const answer = n ? new TextDecoder().decode(buf.subarray(0, n)).trim().toLowerCase() : 'n';
    if (answer !== 'y' && answer !== 'yes') {
      console.log('Cancelled.');
      Deno.exit(0);
    }
  }
  
  console.log(`\n[${step}] Creating branch: ${branchName}`);
  const branchResult = await runCommand(['git', 'checkout', '-b', branchName]);
  if (!branchResult.success) {
    console.error(`ERROR: Failed to create branch: ${branchResult.output}`);
    Deno.exit(1);
  }
  
  console.log(`[${step}] Creating plan directory: ${planDir}`);
  await ensureDir(planDir);
  
  const planContent = `---
id: ${taskId}
title: ${title}
epic: ${epicLabel}
status: planning
depends_on: []
created: ${formatDate()}
---

# ${title}

## Description

${description || '_Add task description here_'}

## Acceptance Criteria

- [ ] _Add acceptance criteria_

## Implementation Notes

_Add implementation notes here_
`;
  
  console.log(`[${step}] Creating plan file: ${planPath}`);
  await Deno.writeTextFile(planPath, planContent);
  
  console.log(`[${step}] Committing plan file`);
  const addResult = await runCommand(['git', 'add', planPath]);
  if (!addResult.success) {
    console.error(`ERROR: Failed to stage plan file: ${addResult.output}`);
    Deno.exit(1);
  }
  
  const commitResult = await runCommand(['git', 'commit', '-m', `docs: create plan for ${taskId}`]);
  if (!commitResult.success) {
    console.error(`ERROR: Failed to commit: ${commitResult.output}`);
    Deno.exit(1);
  }
  
  console.log(`[${step}] Pushing branch to remote`);
  const pushResult = await runCommand(['git', 'push', '-u', 'origin', branchName]);
  if (!pushResult.success) {
    console.error(`ERROR: Failed to push: ${pushResult.output}`);
    Deno.exit(1);
  }
  
  console.log(`[${step}] Creating merge request`);
  const gitlab = createGitLabClient();
  
  const mrDescription = `## Task: ${taskId}

**Epic:** \`${epicLabel}\`
**Branch:** \`${branchName}\`

${description || '_Add task description_'}

### Checklist
- [ ] Plan reviewed
- [ ] Acceptance criteria defined
- [ ] Ready for implementation
`;
  
  const mr = await gitlab.createMergeRequest(
    branchName,
    'main',
    `${taskId}: ${title}`,
    mrDescription,
    [epicLabel, 'status::planning'],
  );
  
  console.log(`\n=== Task Created Successfully ===\n`);
  console.log(`Task ID:    ${taskId}`);
  console.log(`Branch:     ${branchName}`);
  console.log(`MR:         !${mr.iid}`);
  console.log(`URL:        ${mr.web_url}`);
  console.log('');
}

if (import.meta.main) {
  await createTask();
}
