#!/usr/bin/env -S deno run --allow-all --unstable-kv

import { parse } from '@std/flags';
import { join } from '@std/path';
import { createGitLabClient, type GitLabClient } from '../src/gitlab.ts';

const args = parse(Deno.args, {
  string: ['org', 'description', 'project-name'],
  boolean: ['cleanup'],
  default: {
    org: '',
    description: 'Test project for agentic workflow',
    'project-name': '',
    cleanup: true,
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

  const ciRegistryImage = Deno.env.get('CI_REGISTRY_IMAGE');
  const ciCommitSha = Deno.env.get('CI_COMMIT_SHA');
  const groupToken = Deno.env.get('GITLAB_GROUP_ACCESS_TOKEN');

  if (ciRegistryImage && ciCommitSha) {
    console.log('Setting GITLAB_AGENCY_IMAGE CI variable...');
    const setImageResponse = await fetch(
      `https://${gitlabHost}/api/v4/projects/${project.id}/variables`,
      {
        method: 'POST',
        headers: {
          'PRIVATE-TOKEN': token || '',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          key: 'GITLAB_AGENCY_IMAGE',
          value: `${ciRegistryImage}:${ciCommitSha}`,
        }),
      },
    );
    if (!setImageResponse.ok) {
      const error = await setImageResponse.text();
      console.log(`  Warning: Could not set CI variable: ${setImageResponse.status} - ${error}`);
    } else {
      console.log(`  ✓ Set GITLAB_AGENCY_IMAGE to ${ciRegistryImage}:${ciCommitSha}`);
    }
  }

  if (groupToken) {
    console.log('Setting GITLAB_GROUP_ACCESS_TOKEN CI variable...');
    const setTokenResponse = await fetch(
      `https://${gitlabHost}/api/v4/projects/${project.id}/variables`,
      {
        method: 'POST',
        headers: {
          'PRIVATE-TOKEN': token || '',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          key: 'GITLAB_GROUP_ACCESS_TOKEN',
          value: groupToken,
        }),
      },
    );
    if (!setTokenResponse.ok) {
      const error = await setTokenResponse.text();
      console.log(
        `  Warning: Could not set GITLAB_GROUP_ACCESS_TOKEN: ${setTokenResponse.status} - ${error}`,
      );
    } else {
      console.log('  ✓ Set GITLAB_GROUP_ACCESS_TOKEN');
    }
  }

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

async function createFile(
  gitlab: GitLabClient,
  filePath: string,
  content: string,
  branch: string,
): Promise<void> {
  console.log(`Creating file: ${filePath} on ${branch}`);
  await gitlab.createFile(filePath, content, {
    message: `Create ${filePath}`,
    branch,
  });
}

async function createMr(
  gitlab: GitLabClient,
  sourceBranch: string,
  targetBranch: string,
  title: string,
  description: string,
  labels: string[],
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

async function getMrNotes(
  gitlab: GitLabClient,
  iid: number,
): Promise<Array<{ author: string; body: string }>> {
  const notes = await gitlab.getMergeRequestNotes(iid);
  return notes.map((n) => ({ author: n.author.username, body: n.body }));
}

async function createIssue(
  gitlab: GitLabClient,
  title: string,
  description: string,
  labels: string[],
): Promise<{ iid: number; web_url: string }> {
  console.log(`Creating issue: ${title}`);
  const issue = await gitlab.createIssue({
    title,
    description,
    labels,
  });
  console.log(`✓ Created issue #${issue.iid}: ${issue.web_url}`);
  return { iid: issue.iid, web_url: issue.web_url };
}

async function cleanup(
  gitlab: GitLabClient,
  branches: string[],
  mrIids: number[],
  issueIids: number[],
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

  for (const issueIid of issueIids) {
    try {
      console.log(`Closing issue #${issueIid}`);
      await gitlab.closeIssue(issueIid);
      console.log(`✓ Closed issue #${issueIid}`);
    } catch (e) {
      console.log(`  Warning: Could not close issue #${issueIid}: ${(e as Error).message}`);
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

async function waitForPipelines(
  gitlabHost: string,
  projectPath: string,
  token: string,
  timeoutMs: number = 120000,
): Promise<{ success: boolean; pipelines: unknown[] }> {
  console.log(`Waiting for pipelines in ${projectPath}...`);

  const startTime = Date.now();
  const pollInterval = 5000;

  while (Date.now() - startTime < timeoutMs) {
    const response = await fetch(
      `https://${gitlabHost}/api/v4/projects/${encodeURIComponent(projectPath)}/pipelines`,
      {
        headers: { 'PRIVATE-TOKEN': token },
      },
    );

    if (!response.ok) {
      console.log(`  Warning: Failed to fetch pipelines: ${response.status}`);
      await new Promise((r) => setTimeout(r, pollInterval));
      continue;
    }

    const pipelines = await response.json() as Array<{
      id: number;
      status: string;
      ref: string;
      source: string;
      web_url: string;
    }>;

    const running = pipelines.filter((p) =>
      p.status === 'running' || p.status === 'pending' || p.status === 'created'
    );

    if (running.length === 0) {
      const failed = pipelines.filter((p) => p.status === 'failed');
      const success = pipelines.filter((p) => p.status === 'success');

      console.log(`  Pipelines completed: ${success.length} successful, ${failed.length} failed`);

      for (const p of pipelines.slice(0, 5)) {
        console.log(`    - ${p.ref}: ${p.status}`);
        console.log(`      ${p.web_url}`);
      }

      return { success: failed.length === 0, pipelines };
    }

    console.log(`  ${running.length} pipelines still running...`);

    for (const p of running.slice(0, 3)) {
      console.log(`    Pipeline #${p.id} (${p.ref}): ${p.status}`);
      const jobsResponse = await fetch(
        `https://${gitlabHost}/api/v4/projects/${
          encodeURIComponent(projectPath)
        }/pipelines/${p.id}/jobs`,
        {
          headers: { 'PRIVATE-TOKEN': token },
        },
      );
      if (jobsResponse.ok) {
        const jobs = await jobsResponse.json() as Array<{
          name: string;
          status: string;
          duration?: number;
        }>;
        for (const job of jobs) {
          const duration = job.duration ? ` (${Math.round(job.duration)}s)` : '';
          console.log(`      - ${job.name}: ${job.status}${duration}`);
        }
      }
    }

    await new Promise((r) => setTimeout(r, pollInterval));
  }

  console.log(`  Timeout waiting for pipelines after ${timeoutMs / 1000}s`);
  return { success: false, pipelines: [] };
}

async function main() {
  const projectName = args['project-name'] || generateProjectName();
  const org = args.org as string;

  console.log('='.repeat(60));
  console.log(`GitLab Agency Workflow Integration Test: ${projectName}`);
  console.log('='.repeat(60));
  console.log(`Organization: ${org || '(default)'}`);
  console.log(`Project: ${projectName}`);
  console.log(`Cleanup: ${args.cleanup}`);
  console.log('='.repeat(60));

  const results: { name: string; passed: boolean; error?: string }[] = [];
  const createdBranches: string[] = [];
  const createdMrIids: number[] = [];
  const createdIssueIids: number[] = [];

  let gitlab: GitLabClient | undefined;
  let projectPath: string | undefined;
  let projectUrl: string | undefined;

  try {
    const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('CI_JOB_TOKEN');
    if (!token) {
      throw new Error('GITLAB_TOKEN or CI_JOB_TOKEN environment variable required');
    }

    const apiUrl = 'https://gitlab.techtailors.net/api/v4';
    const gitlabHost = 'gitlab.techtailors.net';

    console.log('\n[Setup] Configuring glab...');
    await setupGlab();
    results.push({ name: 'Configure glab', passed: true });

    console.log('\n[Setup] Creating project via setup.ts...');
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
      `https://${gitlabHost}/api/v4/projects/${encodeURIComponent(project.path)}`,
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

    // ===========================================
    // PART 1: Basic Workflow Tests
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('PART 1: Basic Workflow Tests');
    console.log('='.repeat(60));

    console.log('\n[1.1] Creating epic planning branch...');
    const epicBranch = 'plan/EPIC-001-test-workflow';
    await createBranch(gitlab, epicBranch, 'main');
    createdBranches.push(epicBranch);
    console.log(`  Branch URL: ${projectUrl}/-/tree/${encodeURIComponent(epicBranch)}`);
    results.push({ name: 'Create epic branch', passed: true });

    console.log('\n[1.2] Creating epic merge request...');
    const epicMrIid = await createMr(
      gitlab,
      epicBranch,
      'main',
      'EPIC-001: Test Workflow Integration',
      `## Overview\n\nThis is an integration test for the gitlab-agency workflow.\n\n## Acceptance Criteria\n\n- [ ] Branch creates correctly\n- [ ] MR creates correctly\n- [ ] Files are created via API\n- [ ] Notes can be added to MR`,
      ['epic::001-test-workflow', 'status::planning'],
    );
    createdMrIids.push(epicMrIid);
    results.push({ name: 'Create epic MR', passed: true });

    console.log('\n[1.3] Adding note to MR...');
    await gitlab.createMergeRequestNote(
      epicMrIid,
      '## Test Note\n\nThis is a test note from the integration test.',
    );
    results.push({ name: 'Create MR note', passed: true });

    const mrData = await getMr(gitlab, epicMrIid);
    results.push({
      name: 'Verify MR state is opened',
      passed: mrData.state === 'opened',
    });

    const notes = await getMrNotes(gitlab, epicMrIid);
    const hasTestNote = notes.some((n) => n.body.includes('Test Note'));
    results.push({
      name: 'Verify MR note exists',
      passed: hasTestNote,
    });

    console.log('\n[1.4] Creating labels...');
    await gitlab.ensureLabel('status::planning', '#428BCA', 'Currently being planned');
    await gitlab.ensureLabel('status::implementing', '#69D100', 'Currently being implemented');
    await gitlab.ensureLabel('status::completed', '#5CB85C', 'Task completed successfully');
    results.push({ name: 'Create labels', passed: true });

    console.log('\n[1.5] Creating task branch and files...');
    const taskBranch = 'execute/TASK-001-verify-api';
    await createBranch(gitlab, taskBranch, epicBranch);
    createdBranches.push(taskBranch);
    console.log(`  Branch URL: ${projectUrl}/-/tree/${encodeURIComponent(taskBranch)}`);
    results.push({ name: 'Create task branch', passed: true });

    const taskPlanContent = `---
id: TASK-001
title: Verify API Integration
epic: epic::001-test-workflow
status: implementing
depends_on: []
---

# Task Plan

## Implementation Steps
1. This is a test task
2. Do nothing, simply write "Hello, world"
`;
    const taskPlanPath = 'plans/001-test-workflow/TASK-001-verify-api/plan.md';
    await createFile(
      gitlab,
      taskPlanPath,
      taskPlanContent,
      taskBranch,
    );
    console.log(
      `  File URL: ${projectUrl}/-/blob/${encodeURIComponent(taskBranch)}/${
        encodeURIComponent(taskPlanPath)
      }`,
    );
    results.push({ name: 'Create task plan file', passed: true });

    console.log('\n[1.6] Creating task MR...');
    const taskMrIid = await createMr(
      gitlab,
      taskBranch,
      'main',
      'TASK-001: Verify API Integration',
      `## Task\n\nThis task verifies API integration.\n\n**Epic:** \`001-test-workflow\`\n\n---\n\n/label ~"epic::001-test-workflow" ~"status::implementing"`,
      ['epic::001-test-workflow', 'status::implementing'],
    );
    createdMrIids.push(taskMrIid);
    results.push({ name: 'Create task MR', passed: true });

    const taskMrData = await getMr(gitlab, taskMrIid);
    results.push({
      name: 'Verify task MR state is opened',
      passed: taskMrData.state === 'opened',
    });

    console.log('\n[1.7] Creating issues...');
    const epicIssue = await createIssue(
      gitlab,
      'EPIC-001: Test Workflow Integration',
      `## Overview\n\nThis is an integration test for the gitlab-agency workflow.\n\n## Acceptance Criteria\n\n- [ ] Branch creates correctly\n- [ ] MR creates correctly\n- [ ] Issues can be created\n- [ ] Files are created via API`,
      ['epic::001-test-workflow', 'status::planning'],
    );
    createdIssueIids.push(epicIssue.iid);
    results.push({ name: 'Create epic issue', passed: true });

    const taskIssue = await createIssue(
      gitlab,
      'TASK-001: Verify API Integration',
      `## Task\n\nThis task verifies API integration.\n\n**Epic:** \`001-test-workflow\`\n\n## Implementation Steps\n\n1. Create branches via API\n2. Create MRs via API\n3. Create issues via API\n4. Verify all side effects`,
      ['epic::001-test-workflow', 'status::implementing'],
    );
    createdIssueIids.push(taskIssue.iid);
    results.push({ name: 'Create task issue', passed: true });

    // ===========================================
    // PART 2: Planning Flow Tests
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('PART 2: Planning Flow Tests');
    console.log('='.repeat(60));

    console.log('\n[2.1] Creating planning branch for planning flow test...');
    const planningBranch = 'plan/TASK-002-create-endpoint';
    await createBranch(gitlab, planningBranch, 'main');
    createdBranches.push(planningBranch);
    console.log(`  Branch URL: ${projectUrl}/-/tree/${encodeURIComponent(planningBranch)}`);
    results.push({ name: 'Create planning branch', passed: true });

    console.log('\n[2.2] Creating task plan file for planning...');
    const planningTaskContent = `---
id: TASK-002
title: Create API Endpoint
epic: epic::001-test-workflow
status: planning
depends_on: []
created: 2026-03-22
---

# Task: Create API Endpoint

## Description

Create a REST API endpoint for user management with authentication.

## Acceptance Criteria

- [ ] Endpoint responds to GET /api/users
- [ ] Returns JSON response
- [ ] Includes proper error handling
- [ ] Requires authentication
`;
    const planningTaskPath = 'plans/001-test-workflow/TASK-002-create-endpoint/plan.md';
    await createFile(
      gitlab,
      planningTaskPath,
      planningTaskContent,
      planningBranch,
    );
    results.push({ name: 'Create planning task file', passed: true });

    console.log('\n[2.3] Creating planning MR (without status label)...');
    const planningMrIid = await createMr(
      gitlab,
      planningBranch,
      'main',
      'TASK-002: Create API Endpoint',
      `## Task: Create API Endpoint\n\n**Epic:** \`001-test-workflow\`\n\nThis task will be planned using the AI planning workflow.\n\nTask file has been created at: \`plans/001-test-workflow/TASK-002-create-endpoint/plan.md\``,
      [],
    );
    createdMrIids.push(planningMrIid);
    results.push({ name: 'Create planning MR', passed: true });

    console.log('\n[2.4] Verifying planning MR has no status label...');
    const planningMrData = await getMr(gitlab, planningMrIid);
    const hasNoStatusLabel = !planningMrData.description.includes('status::');
    results.push({
      name: 'Planning MR has no initial status label',
      passed: hasNoStatusLabel,
      error: hasNoStatusLabel ? undefined : 'MR should not have status label',
    });

    console.log('\n[2.5] Verifying branch naming convention...');
    const validBranchName = planningBranch === 'plan/TASK-002-create-endpoint';
    results.push({
      name: 'Branch follows plan/TASK-XXX-slug convention',
      passed: validBranchName,
      error: validBranchName ? undefined : 'Invalid branch name',
    });

    console.log('\n[2.6] Verifying planning task file exists in branch...');
    try {
      const fileContent = await gitlab.getFile(planningTaskPath, planningBranch);
      const fileValid = fileContent.content.length > 0;
      results.push({
        name: 'Planning task file exists in branch',
        passed: fileValid,
        error: fileValid ? undefined : 'File content is empty',
      });
    } catch (e) {
      results.push({
        name: 'Planning task file exists in branch',
        passed: false,
        error: (e as Error).message,
      });
    }

    // ===========================================
    // PART 3: Wait for Child Project Pipelines
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('PART 3: Wait for Child Project Pipelines');
    console.log('='.repeat(60));

    console.log('\n[3.1] Waiting for pipelines...');
    const pipelineResult = await waitForPipelines(
      gitlabHost,
      projectPath!,
      token,
      180000,
    );
    if (pipelineResult.success) {
      results.push({ name: 'Child pipelines passed', passed: true });
    } else {
      results.push({
        name: 'Child pipelines passed',
        passed: false,
        error: 'Some pipelines failed',
      });
    }

    // ===========================================
    // Cleanup
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('CLEANUP');
    console.log('='.repeat(60));

    console.log('\n[Cleanup] Cleaning up...');
    if (args.cleanup && projectPath && gitlab) {
      await cleanup(gitlab, createdBranches, createdMrIids, createdIssueIids);
      results.push({ name: 'Cleanup', passed: true });
    } else {
      console.log('Skipping cleanup (--cleanup=false)');
      results.push({ name: 'Cleanup (skipped)', passed: true });
    }

    console.log('\n[Cleanup] Archiving project...');
    if (args.cleanup && gitlab) {
      try {
        await gitlab.archiveProject();
        console.log('✓ Project archived successfully');
        results.push({ name: 'Archive project', passed: true });
      } catch (e) {
        console.log(`  Warning: Could not archive project: ${(e as Error).message}`);
        results.push({ name: 'Archive project', passed: false, error: (e as Error).message });
      }
    } else {
      console.log('Skipping archive (--cleanup=false)');
      results.push({ name: 'Archive project (skipped)', passed: true });
    }

    // ===========================================
    // Summary
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('Integration Test Results');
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

    console.log('\n✓ All integration tests passed!');
  } catch (error) {
    console.error('\n' + '='.repeat(60));
    console.error('✗ Integration test failed!');
    console.error('='.repeat(60));
    console.error(error instanceof Error ? error.message : String(error));

    if (args.cleanup && projectPath && gitlab) {
      try {
        await cleanup(gitlab, createdBranches, createdMrIids, createdIssueIids);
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
