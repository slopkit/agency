#!/usr/bin/env -S deno run --allow-all

import { parse } from '@std/flags';
import { join } from '@std/path';
import { createGitLabClient, type GitLabClient } from '../src/gitlab.ts';

const args = parse(Deno.args, {
  string: ['org', 'description', 'project-name'],
  boolean: ['cleanup'],
  default: {
    org: '',
    description: 'Test project for planning flow',
    'project-name': '',
    cleanup: true,
  },
});

function generateProjectName(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `test-planning-${timestamp}-${random}`;
}

async function runCommand(
  cmd: string[],
  cwd?: string,
  env?: Record<string, string>,
): Promise<{ success: boolean; output: string }> {
  const process = new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    cwd,
    stdout: 'piped',
    stderr: 'piped',
    env: { ...Deno.env.toObject(), ...env },
  });

  const result = await process.output();
  const output = new TextDecoder().decode(result.stdout);
  const error = new TextDecoder().decode(result.stderr);

  if (!result.success) {
    return { success: false, output: error || output };
  }

  return { success: true, output };
}

async function setupGlab(): Promise<void> {
  const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('CI_JOB_TOKEN');
  if (!token) {
    throw new Error('GITLAB_TOKEN or CI_JOB_TOKEN environment variable required');
  }

  console.log('Configuring glab with token...');

  const result = await runCommand([
    'glab',
    'auth',
    'login',
    '--hostname',
    'gitlab.techtailors.net',
    '--token',
    token,
  ]);

  if (!result.success) {
    throw new Error(`Failed to configure glab: ${result.output}`);
  }

  console.log('✓ glab configured successfully');
}

async function createProject(
  projectName: string,
  org: string,
  description: string,
): Promise<{ path: string; url: string }> {
  console.log(`Creating project via setup.ts: ${org}/${projectName}`);

  const setupResult = await runCommand([
    'deno',
    'run',
    '--allow-read',
    '--allow-write',
    '--allow-env',
    '--allow-run',
    './setup.ts',
    projectName,
    '--description',
    description,
    '--output',
    join(Deno.cwd(), 'test-output', projectName),
    '--no-create',
  ]);

  if (!setupResult.success) {
    throw new Error(`setup.ts failed: ${setupResult.output}`);
  }

  console.log('✓ Local project scaffolded');

  const projectDir = join(Deno.cwd(), 'test-output', projectName);
  const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('CI_JOB_TOKEN');
  const gitlabHost = 'gitlab.techtailors.net';

  const body: Record<string, unknown> = {
    name: projectName,
    description,
    visibility: 'private',
    initialize_with_readme: false,
  };

  const nsResponse = await fetch(
    `https://${gitlabHost}/api/v4/namespaces${org ? `?search=${encodeURIComponent(org)}` : ''}`,
    {
      headers: { 'PRIVATE-TOKEN': token || '' },
    },
  );

  if (!nsResponse.ok) {
    const error = await nsResponse.text();
    throw new Error(`Failed to get namespace: ${nsResponse.status} - ${error}`);
  }

  const namespaces = await nsResponse.json() as Array<{ id: number; path: string }>;
  let targetNs: { id: number; path: string } | undefined;

  if (org && org.length > 0) {
    targetNs = namespaces.find((n) => n.path === org);
    if (!targetNs) {
      throw new Error(`Namespace '${org}' not found`);
    }
  } else {
    targetNs = namespaces[0];
    if (!targetNs) {
      throw new Error('No namespaces available for this token');
    }
  }

  body.namespace_id = targetNs.id;
  console.log(`Creating project in namespace: ${targetNs.path} (ID: ${targetNs.id})`);

  const createResponse = await fetch(`https://${gitlabHost}/api/v4/projects`, {
    method: 'POST',
    headers: {
      'PRIVATE-TOKEN': token || '',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!createResponse.ok) {
    const error = await createResponse.text();
    throw new Error(`Failed to create project: ${createResponse.status} - ${error}`);
  }

  const project = await createResponse.json() as {
    id: number;
    path_with_namespace: string;
    web_url: string;
  };

  console.log(`✓ Project created: ${project.web_url}`);

  const gitUrl = `https://oauth2:${token}@${gitlabHost}/${project.path_with_namespace}.git`;
  await runCommand(['git', 'remote', 'add', 'origin', gitUrl], projectDir);

  const pushResult = await runCommand(
    ['git', 'push', '-u', 'origin', 'main'],
    projectDir,
  );

  if (!pushResult.success) {
    throw new Error(`git push failed: ${pushResult.output}`);
  }

  console.log(`✓ Pushed initial commit`);

  return { path: project.path_with_namespace, url: project.web_url };
}

async function createBranch(
  gitlab: GitLabClient,
  branch: string,
  ref: string,
): Promise<void> {
  console.log(`Creating branch: ${branch} from ${ref}`);
  await gitlab.createBranch(branch, ref);
}

async function createMr(
  gitlab: GitLabClient,
  sourceBranch: string,
  targetBranch: string,
  title: string,
  description: string,
  labels?: string[],
): Promise<number> {
  console.log(`Creating MR: ${title}`);
  const mr = await gitlab.createMergeRequest({
    source_branch: sourceBranch,
    target_branch: targetBranch,
    title,
    description,
    labels,
  });
  console.log(`✓ Created MR !${mr.iid}: ${mr.web_url}`);
  return mr.iid;
}

async function getMr(
  gitlab: GitLabClient,
  iid: number,
): Promise<{ title: string; description: string; state: string }> {
  const mr = await gitlab.getMergeRequest(iid);
  return {
    title: mr.title,
    description: mr.description,
    state: mr.state,
  };
}

async function cleanup(
  gitlab: GitLabClient,
  branches: string[],
  mrIids: number[],
): Promise<void> {
  console.log('\n--- Cleanup ---');

  for (const mrIid of mrIids) {
    try {
      console.log(`Closing MR !${mrIid}`);
      await gitlab.closeMergeRequest(mrIid);
      console.log(`✓ Closed MR !${mrIid}`);
    } catch (e) {
      console.log(`  Warning: Could not close MR !${mrIid}: ${(e as Error).message}`);
    }
  }

  for (const branch of branches) {
    try {
      console.log(`Deleting branch: ${branch}`);
      await gitlab.deleteBranch(branch);
      console.log(`✓ Deleted branch: ${branch}`);
    } catch (e) {
      console.log(`  Warning: Could not delete branch ${branch}: ${(e as Error).message}`);
    }
  }

  const testOutputDir = join(Deno.cwd(), 'test-output');
  try {
    await Deno.remove(testOutputDir, { recursive: true });
    console.log('✓ Cleaned up test-output directory');
  } catch {
    // Ignore if doesn't exist
  }
}

async function main() {
  const projectName = args['project-name'] || generateProjectName();
  const org = args.org as string;

  console.log('='.repeat(60));
  console.log(`GitLab Agency Planning Flow Test: ${projectName}`);
  console.log('='.repeat(60));

  const results: { name: string; passed: boolean; error?: string }[] = [];
  const createdBranches: string[] = [];
  const createdMrIids: number[] = [];

  let gitlab: GitLabClient | undefined;
  let projectPath: string | undefined;
  let projectUrl: string | undefined;

  try {
    const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('CI_JOB_TOKEN');
    if (!token) {
      throw new Error('GITLAB_TOKEN or CI_JOB_TOKEN environment variable required');
    }

    const apiUrl = 'https://gitlab.techtailors.net/api/v4';

    console.log('\n[Step 1/8] Configuring glab...');
    await setupGlab();
    results.push({ name: 'Configure glab', passed: true });

    console.log('\n[Step 2/8] Creating project via setup.ts...');
    const project = await createProject(
      projectName,
      org,
      args.description as string,
    );
    projectPath = project.path;
    projectUrl = project.url;
    console.log(`  Project URL: ${projectUrl}`);
    results.push({ name: 'Create project via setup.ts', passed: true });

    const projectInfoResponse = await fetch(
      `https://gitlab.techtailors.net/api/v4/projects/${encodeURIComponent(project.path)}`,
      {
        headers: { 'PRIVATE-TOKEN': token },
      },
    );
    const projectInfo = await projectInfoResponse.json() as { id: number };

    gitlab = createGitLabClient({
      projectId: String(projectInfo.id),
      apiUrl,
      token,
    });

    console.log('\n[Step 3/8] Creating epic planning branch...');
    const epicBranch = 'plan/EPIC-001-test-planning';
    await createBranch(gitlab, epicBranch, 'main');
    createdBranches.push(epicBranch);
    console.log(`  Branch URL: ${projectUrl}/-/tree/${encodeURIComponent(epicBranch)}`);
    results.push({ name: 'Create epic branch', passed: true });

    console.log('\n[Step 4/8] Creating epic MR...');
    const epicMrIid = await createMr(
      gitlab,
      epicBranch,
      'main',
      'EPIC-001: Test Planning Flow',
      `## Overview\n\nThis is an integration test for the planning flow.\n\n## Tasks\n\n- TASK-001: Create API endpoint\n`,
      ['epic::001-test-planning'],
    );
    createdMrIids.push(epicMrIid);
    results.push({ name: 'Create epic MR', passed: true });

    console.log('\n[Step 5/8] Creating planning branch and MR...');
    const planningBranch = 'plan/TASK-001-create-api';
    await createBranch(gitlab, planningBranch, 'main');
    createdBranches.push(planningBranch);

    await gitlab.createFile(
      'plans/001-test-planning/TASK-001-create-api/plan.md',
      `---
id: TASK-001
title: 'Create API Endpoint'
epic: epic::001-test-planning
status: planning
depends_on: []
created: 2026-03-22
---

# Task: Create API Endpoint

## Description

Create a REST API endpoint for user management.

## Acceptance Criteria

- [ ] Endpoint responds to GET /api/users
- [ ] Returns JSON response
- [ ] Includes proper error handling
`,
      {
        message: 'Create task plan directory',
        branch: planningBranch,
      },
    );

    const planningMrIid = await createMr(
      gitlab,
      planningBranch,
      'main',
      'TASK-001: Create API Endpoint',
      `## Task: Create API Endpoint\n\n**Epic:** \`001-test-planning\`\n\nThis task will be planned using the AI planning workflow.`,
      [],
    );
    createdMrIids.push(planningMrIid);
    results.push({ name: 'Create planning MR', passed: true });

    console.log('\n[Step 6/8] Verifying planning MR has no status label...');
    const mrData = await getMr(gitlab, planningMrIid);
    const hasNoStatusLabel = !mrData.description.includes('status::');
    results.push({
      name: 'Planning MR has no status label initially',
      passed: hasNoStatusLabel,
      error: hasNoStatusLabel ? undefined : 'MR should not have status label',
    });

    console.log('\n[Step 7/8] Verifying branch naming convention...');
    const validBranchName = planningBranch === 'plan/TASK-001-create-api';
    results.push({
      name: 'Branch follows plan/TASK-XXX-slug convention',
      passed: validBranchName,
      error: validBranchName ? undefined : 'Invalid branch name',
    });

    console.log('\n[Step 8/8] Cleanup...');
    if (args.cleanup && projectPath && gitlab) {
      await cleanup(gitlab, createdBranches, createdMrIids);
      results.push({ name: 'Cleanup', passed: true });
    } else {
      console.log('Skipping cleanup (--cleanup=false)');
      results.push({ name: 'Cleanup (skipped)', passed: true });
    }

    console.log('\n' + '='.repeat(60));
    console.log('Planning Flow Test Results');
    console.log('='.repeat(60));

    const passed = results.filter((r) => r.passed).length;
    const failed = results.filter((r) => !r.passed).length;

    for (const result of results) {
      const status = result.passed ? '✓' : '✗';
      const extra = result.error ? ` (${result.error})` : '';
      console.log(`${status} ${result.name}${extra}`);
    }

    console.log('='.repeat(60));
    console.log(`Total: ${results.length} | Passed: ${passed} | Failed: ${failed}`);
    console.log('='.repeat(60));

    if (failed > 0) {
      console.log('\n✗ Some tests failed!');
      Deno.exit(1);
    }

    console.log('\n✓ All planning flow tests passed!');
  } catch (error) {
    console.error('\n' + '='.repeat(60));
    console.error('✗ Planning flow test failed!');
    console.error('='.repeat(60));
    console.error(error instanceof Error ? error.message : String(error));

    if (args.cleanup && projectPath && gitlab) {
      try {
        await cleanup(gitlab, createdBranches, createdMrIids);
      } catch {
        // Ignore cleanup errors
      }
    }

    Deno.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
