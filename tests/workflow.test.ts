#!/usr/bin/env -S deno run --allow-all --unstable-kv

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir, exists } from '@std/fs';
import { createGitLabClient, type GitLabClient } from '../src/gitlab.ts';
import { loadConfig } from '../src/config.ts';

const args = parse(Deno.args, {
  string: ['org', 'description', 'model', 'provider'],
  boolean: ['cleanup', 'dry-run'],
  default: {
    org: 'dev-agency-sandbox',
    description: 'Test project for agentic workflow',
    model: 'claude-3-5-sonnet-20241022',
    provider: 'anthropic',
    cleanup: true,
    'dry-run': false,
  },
});

function generateProjectName(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `test-${timestamp}-${random}`;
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
  const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);

  return { success: result.success, output };
}

async function createGitLabProject(
  gitlab: GitLabClient,
  projectName: string,
  org: string,
  description: string,
): Promise<{ path: string; url: string }> {
  console.log(`Creating GitLab project: ${org}/${projectName}`);

  const result = await runCommand([
    'glab',
    'repo',
    'create',
    `${org}/${projectName}`,
    '--name',
    projectName,
    '--description',
    description,
    '--visibility',
    'private',
  ]);

  if (!result.success) {
    throw new Error(`Failed to create GitLab project: ${result.output}`);
  }

  const projectPath = `${org}/${projectName}`;
  const projectUrl = `https://gitlab.techtailors.net/${projectPath}`;

  console.log(`Project created: ${projectUrl}`);

  return { path: projectPath, url: projectUrl };
}

async function setupLocalProject(
  projectName: string,
  description: string,
): Promise<string> {
  const tempDir = await Deno.makeTempDir({ prefix: 'gitlab-agency-test-' });

  console.log(`Setting up local project in: ${tempDir}`);

  const agencyDir = Deno.cwd();

  const setupResult = await runCommand([
    'deno',
    'run',
    '--allow-read',
    '--allow-write',
    '--allow-env',
    '--allow-run',
    join(agencyDir, 'setup.ts'),
    join(tempDir, projectName),
    '--description',
    description,
    '--no-create',
  ]);

  if (!setupResult.success) {
    throw new Error(`Setup failed: ${setupResult.output}`);
  }

  const projectDir = join(tempDir, projectName);

  // Initialize git repo for local testing
  await runCommand(['git', 'init'], projectDir);
  await runCommand(['git', 'branch', '-M', 'main'], projectDir);
  await runCommand(['git', 'add', '.'], projectDir);
  await runCommand(['git', 'commit', '-m', 'Initial commit'], projectDir);

  console.log(`Local project created: ${projectDir}`);
  return projectDir;
}

async function pushToGitLab(
  projectDir: string,
  projectPath: string,
): Promise<void> {
  console.log(`Pushing to GitLab: ${projectPath}`);

  const gitInit = await runCommand(['git', 'init'], projectDir);
  if (!gitInit.success) throw new Error(`git init failed: ${gitInit.output}`);

  await runCommand(['git', 'branch', '-M', 'main'], projectDir);

  const gitAdd = await runCommand(['git', 'add', '.'], projectDir);
  if (!gitAdd.success) throw new Error(`git add failed: ${gitAdd.output}`);

  const gitCommit = await runCommand(['git', 'commit', '-m', 'Initial commit'], projectDir);
  if (!gitCommit.success) throw new Error(`git commit failed: ${gitCommit.output}`);

  const gitRemote = await runCommand([
    'git',
    'remote',
    'add',
    'origin',
    `git@gitlab.techtailors.net:${projectPath}.git`,
  ], projectDir);
  if (!gitRemote.success) throw new Error(`git remote add failed: ${gitRemote.output}`);

  const gitPush = await runCommand(['git', 'push', '-u', 'origin', 'main'], projectDir);
  if (!gitPush.success) throw new Error(`git push failed: ${gitPush.output}`);

  console.log('Pushed to GitLab successfully');
}

async function createMergeRequest(
  gitlab: GitLabClient,
  projectPath: string,
  title: string,
  description: string,
  sourceBranch: string,
  targetBranch: string,
): Promise<number> {
  const projectId = encodeURIComponent(projectPath);

  const mr = await gitlab.createMergeRequest({
    title,
    description,
    source_branch: sourceBranch,
    target_branch: targetBranch,
  });

  console.log(`Created MR: ${title}`);
  return mr.iid;
}

async function createEpicBranch(
  projectDir: string,
  epicNumber: number,
  epicSlug: string,
): Promise<string> {
  const branchName = `plan/EPIC-${String(epicNumber).padStart(3, '0')}-${epicSlug}`;
  const epicLabel = `epic::${String(epicNumber).padStart(3, '0')}-${epicSlug}`;

  await runCommand(['git', 'checkout', '-b', branchName], projectDir);

  const epicDir = join(projectDir, 'plans', epicLabel);
  await ensureDir(epicDir);

  const epicFileName = `EPIC-${String(epicNumber).padStart(3, '0')}-${epicSlug}.md`;
  const epicContent = `---
id: EPIC-${String(epicNumber).padStart(3, '0')}
title: Create Node.js web app with date endpoint
status: planning
labels:
  - ${epicLabel}
---

# EPIC-001: Create Node.js Web App with Date Endpoint

## Overview
Create a minimal Node.js web application with:
- HTTP server that returns current date as JSON
- Client that fetches and displays the date

## Acceptance Criteria
- [ ] Server runs on port 3000
- [ ] GET /date returns JSON with current date
- [ ] Client displays the date from server

## Tasks (to be created)
- TASK-001: Set up project structure
- TASK-002: Implement server endpoint
- TASK-003: Implement client
`;

  await Deno.writeTextFile(join(epicDir, epicFileName), epicContent);

  const projectReadme = join(projectDir, 'plans', 'summary.md');
  await ensureDir(join(projectDir, 'plans'));
  await Deno.writeTextFile(
    projectReadme,
    `# Project Summary

A minimal Node.js web application demonstrating client-server communication.
`,
  );

  await runCommand(['git', 'add', '.'], projectDir);
  await runCommand([
    'git',
    'commit',
    '-m',
    `Create epic EPIC-${String(epicNumber).padStart(3, '0')}: ${epicSlug}`,
  ], projectDir);
  await runCommand(['git', 'push', 'origin', branchName], projectDir);

  return branchName;
}

async function createTaskBranch(
  projectDir: string,
  taskNumber: number,
  taskSlug: string,
  epicLabel: string,
): Promise<string> {
  const branchName = `execute/TASK-${String(taskNumber).padStart(3, '0')}-${taskSlug}`;

  await runCommand(['git', 'checkout', 'main'], projectDir);
  await runCommand(['git', 'checkout', '-b', branchName], projectDir);

  const taskDir = join(
    projectDir,
    'plans',
    epicLabel,
    `TASK-${String(taskNumber).padStart(3, '0')}-${taskSlug}`,
  );
  await ensureDir(taskDir);

  const planContent = `---
id: TASK-${String(taskNumber).padStart(3, '0')}
title: ${taskSlug.replace(/-/g, ' ').replace(/^./, (s) => s.toUpperCase())}
epic: ${epicLabel}
status: ready
depends_on: []
---

# Task Plan

## Implementation Steps
1. Create necessary files
2. Implement core functionality
3. Test the implementation
`;

  await Deno.writeTextFile(join(taskDir, 'plan.md'), planContent);

  await runCommand(['git', 'add', '.'], projectDir);
  await runCommand([
    'git',
    'commit',
    '-m',
    `Create task TASK-${String(taskNumber).padStart(3, '0')}: ${taskSlug}`,
  ], projectDir);
  await runCommand(['git', 'push', 'origin', branchName], projectDir);

  return branchName;
}

async function verifyMergeRequests(
  gitlab: GitLabClient,
  projectPath: string,
  expectedCount: number,
): Promise<number[]> {
  const projectId = encodeURIComponent(projectPath);

  const response = await fetch(
    `https://gitlab.techtailors.net/api/v4/projects/${projectId}/merge_requests?state=opened`,
    { headers: { 'PRIVATE-TOKEN': Deno.env.get('GITLAB_TOKEN') || '' } },
  );

  const mrs = await response.json() as Array<{ iid: number; title: string }>;

  console.log(`Found ${mrs.length} open merge requests`);
  for (const mr of mrs) {
    console.log(`  - MR !${mr.iid}: ${mr.title}`);
  }

  if (mrs.length < expectedCount) {
    throw new Error(`Expected at least ${expectedCount} merge requests, found ${mrs.length}`);
  }

  return mrs.map((mr) => mr.iid);
}

async function archiveProject(projectPath: string): Promise<void> {
  console.log(`Archiving project: ${projectPath}`);

  await runCommand([
    'glab',
    'api',
    '--method',
    'PUT',
    `projects/${encodeURIComponent(projectPath)}`,
    '-f',
    'archived=true',
  ]);

  console.log('Project archived successfully');
}

async function cleanup(tempDir: string): Promise<void> {
  try {
    await Deno.remove(tempDir, { recursive: true });
    console.log(`Cleaned up temp directory: ${tempDir}`);
  } catch (e) {
    console.error(`Failed to cleanup: ${(e as Error).message}`);
  }
}

async function main() {
  const projectName = generateProjectName();
  const projectPath = `${args.org}/${projectName}`;
  let projectDir: string | undefined;
  let gitlab: GitLabClient | undefined;

  console.log('='.repeat(60));
  console.log(`GitLab Agency Workflow Test: ${projectName}`);
  console.log('='.repeat(60));
  console.log(`Organization: ${args.org}`);
  console.log(`Description: ${args.description}`);
  console.log(`Cleanup: ${args.cleanup}`);
  console.log('='.repeat(60));

  try {
    const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('CI_JOB_TOKEN');
    if (!token) {
      throw new Error('GITLAB_TOKEN or CI_JOB_TOKEN environment variable required');
    }

    const gitlabConfig = {
      projectId: encodeURIComponent(projectPath),
      apiUrl: 'https://gitlab.techtailors.net/api/v4',
      token,
    };
    gitlab = createGitLabClient(gitlabConfig);

    // Step 1: Create local project
    console.log('\n[Step 1/7] Creating local project...');
    projectDir = await setupLocalProject(projectName, args.description as string);
    const tempDir = join(projectDir, '..');

    // Step 2: Create GitLab project
    if (!args['dry-run']) {
      console.log('\n[Step 2/7] Creating GitLab project...');
      await createGitLabProject(
        gitlab,
        projectName,
        args.org as string,
        args.description as string,
      );
    }

    // Step 3: Push to GitLab
    if (!args['dry-run']) {
      console.log('\n[Step 3/7] Pushing initial commit...');
      await pushToGitLab(projectDir, projectPath);
    }

    // Step 4: Create EPIC branch and MR
    console.log('\n[Step 4/7] Creating Epic branch and merge request...');
    const epicBranch = await createEpicBranch(projectDir, 1, 'nodejs-date-app');
    const epicLabel = 'epic::001-nodejs-date-app';

    let epicMrIid: number | undefined;
    if (!args['dry-run']) {
      epicMrIid = await createMergeRequest(
        gitlab,
        projectPath,
        'EPIC-001: Create Node.js Web App with Date Endpoint',
        `## Overview\n\nCreate a minimal Node.js web application with:\n- HTTP server returning current date as JSON\n- Client displaying the date\n\n## Acceptance Criteria\n\n- [ ] Server runs on port 3000\n- [ ] GET /date returns JSON with current date\n- [ ] Client displays the date\n\n---\n\n/label ~"${epicLabel}"`,
        epicBranch,
        'main',
      );
    }

    // Step 5: Create Task branches and MRs
    console.log('\n[Step 5/7] Creating Task branches and merge requests...');
    const tasks = [
      { number: 1, slug: 'setup-project-structure' },
      { number: 2, slug: 'implement-server-endpoint' },
      { number: 3, slug: 'implement-client' },
    ];

    const taskMrIids: number[] = [];
    for (const task of tasks) {
      const taskBranch = await createTaskBranch(projectDir, task.number, task.slug, epicLabel);

      if (!args['dry-run'] && epicMrIid) {
        const taskMrIid = await createMergeRequest(
          gitlab,
          projectPath,
          `TASK-${String(task.number).padStart(3, '0')}: ${task.slug.replace(/-/g, ' ')}`,
          `## Task Plan\n\nImplements part of EPIC-001.\n\n---\n\n/label ~"${epicLabel}" ~"status:ready"`,
          taskBranch,
          'main',
        );
        taskMrIids.push(taskMrIid);
      }
    }

    // Step 6: Verify merge requests
    if (!args['dry-run']) {
      console.log('\n[Step 6/7] Verifying merge requests...');
      const allMrIids = epicMrIid ? [epicMrIid, ...taskMrIids] : [];
      const foundMrIids = await verifyMergeRequests(gitlab, projectPath, 4);
      console.log(`✓ Found ${foundMrIids.length} merge requests as expected`);
    }

    // Step 7: Archive project
    if (args.cleanup && !args['dry-run']) {
      console.log('\n[Step 7/7] Archiving project...');
      await archiveProject(projectPath);
    }

    console.log('\n' + '='.repeat(60));
    console.log('✓ Workflow test completed successfully!');
    console.log('='.repeat(60));
    console.log(`\nProject: ${projectPath}`);
    console.log(`Merge Requests: ${epicMrIid ? 1 + taskMrIids.length : 0}`);
    if (epicMrIid) {
      console.log(`  - Epic MR: !${epicMrIid}`);
      taskMrIids.forEach((iid, i) => {
        console.log(`  - Task MR: !${iid}`);
      });
    }

    if (args['dry-run']) {
      console.log('\n[DRY RUN] No changes were pushed to GitLab');
    }
  } catch (error) {
    console.error('\n' + '='.repeat(60));
    console.error('✗ Workflow test failed!');
    console.error('='.repeat(60));
    console.error(error instanceof Error ? error.message : String(error));

    if (args.cleanup && projectPath) {
      try {
        console.log('\nAttempting to archive project...');
        await archiveProject(projectPath);
      } catch {
        // Ignore cleanup errors
      }
    }

    Deno.exit(1);
  } finally {
    if (args.cleanup && projectDir) {
      const parentDir = join(projectDir, '..');
      await cleanup(parentDir);
    }
  }
}

if (import.meta.main) {
  await main();
}
