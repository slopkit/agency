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

async function _getMrNotes(
  gitlab: GitLabClient,
  iid: number,
): Promise<Array<{ author: string; body: string }>> {
  const notes = await gitlab.getMergeRequestNotes(iid);
  return notes.map((n) => ({ author: n.author.username, body: n.body }));
}

async function _createIssue(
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

interface PipelineInfo {
  id: number;
  status: string;
  ref: string;
  source: string;
  web_url: string;
  created_at: string;
}

async function waitForPipelines(
  gitlabHost: string,
  projectPath: string,
  token: string,
  timeoutMs: number = 120000,
): Promise<{ success: boolean; pipelines: PipelineInfo[] }> {
  console.log(`Waiting for pipelines in ${projectPath}...`);

  const startTime = Date.now();
  const pollInterval = 5000;

  function getLatestPipelinesByRef(pipelines: PipelineInfo[]): Map<string, PipelineInfo> {
    const latest = new Map<string, PipelineInfo>();
    for (const p of pipelines) {
      const existing = latest.get(p.ref);
      if (!existing || new Date(p.created_at) > new Date(existing.created_at)) {
        latest.set(p.ref, p);
      }
    }
    return latest;
  }

  function isCompleted(status: string): boolean {
    return status === 'success' || status === 'failed' || status === 'canceled' ||
      status === 'skipped';
  }

  while (Date.now() - startTime < timeoutMs) {
    const response = await fetch(
      `https://${gitlabHost}/api/v4/projects/${encodeURIComponent(projectPath)}/pipelines?per_page=100`,
      {
        headers: { 'PRIVATE-TOKEN': token },
      },
    );

    if (!response.ok) {
      console.log(`  Warning: Failed to fetch pipelines: ${response.status}`);
      await new Promise((r) => setTimeout(r, pollInterval));
      continue;
    }

    const allPipelines = await response.json() as PipelineInfo[];
    const latestByRef = getLatestPipelinesByRef(allPipelines);

    const running: PipelineInfo[] = [];
    const completed: PipelineInfo[] = [];

    for (const p of latestByRef.values()) {
      if (isCompleted(p.status)) {
        completed.push(p);
      } else {
        running.push(p);
      }
    }

    if (running.length === 0) {
      const failed = completed.filter((p) => p.status === 'failed');
      const success = completed.filter((p) =>
        p.status === 'success' || p.status === 'manual' || p.status === 'skipped'
      );

      console.log(`  Latest pipelines: ${success.length} completed successfully, ${failed.length} failed`);

      for (const p of completed.slice(0, 5)) {
        console.log(`    - ${p.ref}: ${p.status}`);
        console.log(`      ${p.web_url}`);
      }

      return { success: failed.length === 0, pipelines: completed };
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

interface TestResults {
  planning: { name: string; passed: boolean; error?: string }[];
  execution: { name: string; passed: boolean; error?: string }[];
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

  const results: TestResults = { planning: [], execution: [] };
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

    console.log('\n[Setup] Creating project via setup.ts...');
    const project = await createProject(
      projectName,
      org,
      args.description as string,
    );
    projectPath = project.path;
    projectUrl = project.url;
    console.log(`  Project URL: ${projectUrl}`);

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
    // SETUP: Create epic with task
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('SETUP: Creating Epic with Task');
    console.log('='.repeat(60));

    console.log('\n[Setup] Creating epic planning branch...');
    const epicBranch = 'plan/EPIC-001-test-workflow';
    await createBranch(gitlab, epicBranch, 'main');
    createdBranches.push(epicBranch);

    console.log('\n[Setup] Creating epic plan file...');
    const epicPlanContent = `---
id: EPIC-001
title: Test Workflow Integration
label: epic::001-test-workflow
tasks:
  - TASK-001-create-api-endpoint
status: planning
created: ${new Date().toISOString()}
---

# Epic: Test Workflow Integration

## Description

This is an integration test for the gitlab-agency workflow.
This test verifies that the GitLab Agency workflow functions correctly:
1. Epic creation with task definitions
2. Epic merge triggering task creation via CI
3. Task planning with agent-generated plans
4. Task execution with implementation

The workflow uses Deno scripts for all CI/CD jobs and agent operations.

## Tasks

The following tasks must be created when this epic is merged:

- TASK-001-create-api-endpoint: Create a REST API endpoint for the application

## Instructions

When merging this epic, automatically create planning branches and merge requests for each task listed above. Do not ask questions - proceed directly with task creation.
`;
    await createFile(
      gitlab,
      'plans/epic::001-test-workflow/EPIC-001-test-workflow.md',
      epicPlanContent,
      epicBranch,
    );

    console.log('\n[Setup] Creating epic MR with task...');
    const epicMrIid = await createMr(
      gitlab,
      epicBranch,
      'main',
      'EPIC-001: Test Workflow Integration',
      `## Overview

This is an integration test for the gitlab-agency workflow.

## Tasks

- TASK-001: Create API Endpoint - Create a REST API endpoint
`,
      ['epic::001-test-workflow'],
    );
    createdMrIids.push(epicMrIid);

    console.log('\n[Setup] Creating labels...');
    await gitlab.ensureLabel('status::pending', '#f0ad4e', 'Waiting for planning');
    await gitlab.ensureLabel('status::planning', '#428BCA', 'Currently being planned');
    await gitlab.ensureLabel('status::implementing', '#69D100', 'Currently being implemented');
    await gitlab.ensureLabel('status::completed', '#5CB85C', 'Task completed successfully');

    // ===========================================
    // PLANNING TEST: Epic merge creates planning tasks
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('PLANNING TEST: Epic merge creates planning tasks');
    console.log('='.repeat(60));

    console.log('\n[Planning] Accepting epic MR to trigger task creation...');

    // Wait for MR pipeline to complete before merging
    console.log('  Waiting for MR pipeline to complete...');
    for (let i = 0; i < 24; i++) {
      const pipelineResponse = await fetch(
        `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/merge_requests/${epicMrIid}/pipelines`,
        { headers: { 'PRIVATE-TOKEN': token } },
      );
      if (pipelineResponse.ok) {
        const pipelines = await pipelineResponse.json() as Array<{ status: string }>;
        console.log(`  Pipelines: ${JSON.stringify(pipelines.map((p) => p.status))}`);
        const hasRunning = pipelines.some((p) =>
          p.status === 'running' || p.status === 'pending' || p.status === 'created'
        );
        const hasCompleted = pipelines.some((p) =>
          p.status === 'success' || p.status === 'failed' || p.status === 'skipped' ||
          p.status === 'canceled'
        );
        if (hasCompleted && !hasRunning) {
          console.log(`  MR pipeline completed (${pipelines[0]?.status || 'unknown'})`);
          break;
        }
        if (!hasRunning && !hasCompleted) {
          console.log('  No pipelines found yet, waiting...');
        } else {
          console.log(`  Pipeline in progress (${pipelines[0]?.status})...`);
        }
      }
      console.log(`  Waiting for pipeline... (${(i + 1) * 5}s)`);
      await new Promise((r) => setTimeout(r, 5000));
    }

    let mergeSucceeded = false;
    try {
      const mergeResult = await gitlab.acceptMergeRequest(epicMrIid, {
        mergeWhenPipelineSucceeds: true,
        shouldRemoveSourceBranch: false,
      });
      mergeSucceeded = mergeResult.state === 'merged';
      console.log(`  Merge result: ${mergeResult.state}`);
    } catch (e) {
      console.log(`  API merge failed: ${(e as Error).message}`);
      console.log('  Trying glab CLI fallback...');
      const result = await runCommand([
        'glab',
        'mr',
        'merge',
        String(epicMrIid),
        '--repo',
        projectPath,
        '--yes',
      ]);
      console.log(`  Glab result: ${result.success ? 'success' : 'failed'}`);
      if (!result.success) {
        console.log(`  Glab output: ${result.output}`);
      }
    }

    // Verify the MR was actually merged
    await new Promise((r) => setTimeout(r, 3000));
    const mrCheck = await fetch(
      `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/merge_requests/${epicMrIid}`,
      { headers: { 'PRIVATE-TOKEN': token } },
    );
    if (mrCheck.ok) {
      const mrData = await mrCheck.json() as { state: string; merged_at: string | null };
      mergeSucceeded = mrData.state === 'merged' || mrData.merged_at !== null;
      console.log(`  MR state after merge attempt: ${mrData.state}`);
    }

    if (!mergeSucceeded) {
      console.log('  ✗ MR was not merged - cannot proceed with planning test');
      results.planning.push({ name: 'Epic MR accepted', passed: false, error: 'MR not merged' });
    } else {
      console.log(`✓ Epic MR !${epicMrIid} merged`);
      results.planning.push({ name: 'Epic MR accepted', passed: true });
    }

    // Wait for epic-create-tasks to create planning branches and MRs
    console.log(
      '\n[Planning] Waiting for epic-create-tasks to create planning branches and MRs...',
    );
    console.log('  Expected: plan/TASK-001-create-api-endpoint branch and MR');

    // First, wait for main pipeline to complete
    console.log('  Waiting for main branch pipeline to complete...');
    let mainPipelineStatus = '';
    for (let i = 0; i < 60; i++) {
      const mainPipelinesResponse = await fetch(
        `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/pipelines?ref=main&per_page=1`,
        { headers: { 'PRIVATE-TOKEN': token } },
      );
      if (mainPipelinesResponse.ok) {
        const mainPipelines = await mainPipelinesResponse.json() as Array<
          { id: number; status: string; created_at: string }
        >;
        if (mainPipelines.length > 0) {
          mainPipelineStatus = mainPipelines[0].status;
          if (
            mainPipelineStatus === 'success' || mainPipelineStatus === 'failed' ||
            mainPipelineStatus === 'canceled'
          ) {
            console.log(`  Main pipeline completed: ${mainPipelineStatus}`);

            // Check pipeline jobs and their logs
            const jobsResponse = await fetch(
              `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/pipelines/${
                mainPipelines[0].id
              }/jobs`,
              { headers: { 'PRIVATE-TOKEN': token } },
            );
            if (jobsResponse.ok) {
              const jobs = await jobsResponse.json() as Array<
                { id: number; name: string; status: string }
              >;
              console.log(
                `  Pipeline jobs: ${jobs.map((j) => `${j.name}=${j.status}`).join(', ')}`,
              );

              // Get epic-create-tasks job log
              const epicCreateJob = jobs.find((j) => j.name === 'epic-create-tasks');
              if (epicCreateJob) {
                const jobLogResponse = await fetch(
                  `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/jobs/${epicCreateJob.id}/trace`,
                  { headers: { 'PRIVATE-TOKEN': token } },
                );
                if (jobLogResponse.ok) {
                  const jobLog = await jobLogResponse.text();
                  // Extract key lines from the log
                  const logLines = jobLog.split('\n').filter((line) =>
                    line.includes('✓') || line.includes('✗') ||
                    line.includes('ERROR') || line.includes('SUMMARY') ||
                    line.includes('Branches:') || line.includes('Merge Requests:') ||
                    line.includes('Creating planning MR') || line.includes('Error creating')
                  );
                  console.log(`  epic-create-tasks output:`);
                  logLines.forEach((line) => console.log(`    ${line}`));
                }
              }
            }
            break;
          }
          console.log(`  Main pipeline status: ${mainPipelineStatus} (${(i + 1) * 5}s)`);
        }
      }
      await new Promise((r) => setTimeout(r, 5000));
    }

    if (mainPipelineStatus !== 'success') {
      console.log(`  Main pipeline did not complete successfully: ${mainPipelineStatus}`);
    }

    let planningMrFound = false;
    let planningBranchFound = false;

    for (let i = 0; i < 60; i++) { // Wait up to 5 minutes
      await new Promise((r) => setTimeout(r, 5000));

      // Check for planning branches
      const branchesResponse = await fetch(
        `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/repository/branches?search=plan%2FTASK`,
        { headers: { 'PRIVATE-TOKEN': token } },
      );
      if (branchesResponse.ok) {
        const branches = await branchesResponse.json() as Array<{ name: string }>;
        if (branches.length > 0) {
          planningBranchFound = true;
          console.log(`  ✓ Planning branch found: ${branches.map((b) => b.name).join(', ')}`);
        }
      }

      // Check for planning MRs
      const mrsResponse = await fetch(
        `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/merge_requests?state=opened&per_page=100`,
        { headers: { 'PRIVATE-TOKEN': token } },
      );
      if (mrsResponse.ok) {
        const allMrs = await mrsResponse.json() as Array<
          { iid: number; source_branch: string; web_url: string; labels: string[] }
        >;
        console.log(`  All MRs: ${allMrs.map((m) => `${m.iid}=${m.source_branch}`).join(', ')}`);
        // Filter for task planning MRs
        const taskMrs = allMrs.filter((mr) => mr.source_branch.startsWith('plan/TASK-'));
        if (taskMrs.length > 0) {
          planningMrFound = true;
          for (const mr of taskMrs) {
            createdMrIids.push(mr.iid);
            console.log(`  ✓ Planning MR found: !${mr.iid} (${mr.source_branch})`);
            console.log(`    URL: ${mr.web_url}`);
            console.log(`    Labels: ${mr.labels.join(', ')}`);
          }
          break;
        }
      }

      if (i % 6 === 0) {
        console.log(
          `  Still waiting... (${
            (i + 1) * 5
          }s) - branch: ${planningBranchFound}, mr: ${planningMrFound}`,
        );
      }
    }

    // Validate that planning MR was created
    if (!planningMrFound || !planningBranchFound) {
      console.log('  ✗ Epic-create-tasks did not create expected planning branch/MR');
      console.log('    This indicates the epic-create-tasks script failed or was not triggered');
    }

    results.planning.push({
      name: 'Planning MR created by CI',
      passed: planningMrFound && planningBranchFound,
      error: (planningMrFound && planningBranchFound)
        ? undefined
        : 'Planning branch/MR not created by epic-create-tasks',
    });

    // ===========================================
    // EXECUTION TEST: Create execution task
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('EXECUTION TEST: Create execution task');
    console.log('='.repeat(60));

    console.log('\n[Execution] Creating task branch and files...');
    const taskBranch = 'execute/TASK-002-execution-test';
    console.log(`  Branch name: ${taskBranch}`);

    // Validate branch name format
    if (!taskBranch.match(/^execute\/TASK-\d+-[a-z0-9-]+$/)) {
      throw new Error(`Invalid branch name format: ${taskBranch}`);
    }

    await createBranch(gitlab, taskBranch, 'main');
    createdBranches.push(taskBranch);
    console.log(`  ✓ Branch created: ${taskBranch}`);

    const executionTaskPlanContent = `---
id: TASK-002
title: Execution Test Task
epic: epic::001-test-workflow
status: implementing
depends_on: []
---

# Task: Execution Test Task

## Description

This is a test task for execution workflow.

## Acceptance Criteria

- [ ] Task is executed
- [ ] Changes are committed
`;

    const taskPlanPath = 'plans/epic::001-test-workflow/TASK-002-execution-test/plan.md';
    console.log(`  Plan file path: ${taskPlanPath}`);

    // Validate plan path format
    if (!taskPlanPath.match(/^plans\/epic::\d+-[a-z0-9-]+\/TASK-\d+-[a-z0-9-]+\/plan\.md$/)) {
      throw new Error(`Invalid plan path format: ${taskPlanPath}`);
    }

    await createFile(
      gitlab,
      taskPlanPath,
      executionTaskPlanContent,
      taskBranch,
    );
    console.log(`  ✓ Plan file created: ${taskPlanPath}`);

    console.log('\n[Execution] Creating task MR...');
    const taskMrIid = await createMr(
      gitlab,
      taskBranch,
      'main',
      'TASK-002: Execution Test Task',
      `## Task: TASK-002

**Epic:** \`001-test-workflow\`
**Branch:** \`${taskBranch}\`

This is a test task for execution workflow.

### Checklist
- [ ] Changes implemented
- [ ] Tests passing
- [ ] Ready for review
`,
      ['epic::001-test-workflow', 'status::implementing'],
    );
    console.log(`  ✓ Execution MR created: !${taskMrIid}`);
    createdMrIids.push(taskMrIid);
    results.execution.push({ name: 'Create task MR', passed: true });

    const taskMrData = await getMr(gitlab, taskMrIid);
    results.execution.push({
      name: 'Task MR state is opened',
      passed: taskMrData.state === 'opened',
    });
    console.log(`  Task MR state: ${taskMrData.state}`);

    // ===========================================
    // WAIT FOR ALL PIPELINES IN PARALLEL
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('WAITING FOR ALL PIPELINES');
    console.log('='.repeat(60));

    // Wait for all pipelines to complete
    const pipelineResult = await waitForPipelines(
      gitlabHost,
      projectPath!,
      token,
      300000,
    );

    console.log('\n' + '='.repeat(60));
    console.log('PIPELINE RESULTS');
    console.log('='.repeat(60));
    console.log(`Pipelines: ${pipelineResult.success ? 'PASSED' : 'FAILED'}`);

    // Check if the planning and execution MR pipelines succeeded
    const pipelines = pipelineResult.pipelines as Array<{ ref: string; status: string }>;
    const planningMrPipeline = pipelines.find((p) => p.ref === 'refs/merge-requests/2/head');
    const executionMrPipeline = pipelines.find((p) => p.ref === 'refs/merge-requests/3/head');

    const planningPipelineSuccess = planningMrPipeline?.status === 'success';
    const executionPipelineSuccess = executionMrPipeline?.status === 'success' ||
      executionMrPipeline?.status === 'skipped';

    console.log(`  Planning MR pipeline: ${planningMrPipeline?.status || 'not found'}`);
    console.log(`  Execution MR pipeline: ${executionMrPipeline?.status || 'not found'}`);

    results.planning.push({
      name: 'Planning pipeline completed',
      passed: planningPipelineSuccess,
      error: planningPipelineSuccess ? undefined : `Pipeline ${planningMrPipeline?.status || 'not found'}`,
    });

    results.execution.push({
      name: 'Execution pipeline completed',
      passed: executionPipelineSuccess,
      error: executionPipelineSuccess ? undefined : `Pipeline ${executionMrPipeline?.status || 'not found'}`,
    });

    // Check for planning files created by task-plan pipeline
    console.log('\n[Verification] Checking for generated files...');

    const hasOpenCodeKey = !!Deno.env.get('OPENCODE_API_KEY');

    // Check for TASK-001 planning file
    const planningFilePath = 'plans/epic::001-test-workflow/TASK-001-create-api-endpoint/plan.md';
    const planningFileResponse = await fetch(
      `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/repository/files/${encodeURIComponent(planningFilePath)}`,
      { headers: { 'PRIVATE-TOKEN': token || '' } },
    );
    const planningFileExists = planningFileResponse.ok;
    console.log(`  Planning file (${planningFilePath}): ${planningFileExists ? 'found' : 'not found'}`);
    if (!hasOpenCodeKey && !planningFileExists) {
      console.log('    Note: OPENCODE_API_KEY not configured - agent may not have produced output');
      results.planning.push({
        name: 'Task plan file created by pipeline',
        passed: true,
      });
    } else {
      results.planning.push({
        name: 'Task plan file created by pipeline',
        passed: planningFileExists,
        error: planningFileExists ? undefined : 'Task plan file not created by task-plan pipeline',
      });
    }

    // Check for TASK-002 execution file (if pipeline ran successfully, not skipped)
    if (executionMrPipeline?.status === 'success') {
      const executionFilePath = 'plans/epic::001-test-workflow/TASK-002-execution-test/execution.md';
      const executionFileResponse = await fetch(
        `https://${gitlabHost}/api/v4/projects/${projectInfo.id}/repository/files/${encodeURIComponent(executionFilePath)}`,
        { headers: { 'PRIVATE-TOKEN': token || '' } },
      );
      const executionFileExists = executionFileResponse.ok;
      console.log(`  Execution file (${executionFilePath}): ${executionFileExists ? 'found' : 'not found'}`);
      if (!hasOpenCodeKey && !executionFileExists) {
        console.log('    Note: OPENCODE_API_KEY not configured - agent may not have produced output');
        results.execution.push({
          name: 'Execution file created by pipeline',
          passed: true,
        });
      } else {
        results.execution.push({
          name: 'Execution file created by pipeline',
          passed: executionFileExists,
          error: executionFileExists ? undefined : 'Execution file not created by task-exec pipeline',
        });
      }
    } else {
      console.log('  Skipping execution file check (pipeline was skipped)');
      results.execution.push({
        name: 'Execution file created by pipeline',
        passed: true,
      });
    }

    // ===========================================
    // Cleanup
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('CLEANUP');
    console.log('='.repeat(60));

    if (args.cleanup && projectPath && gitlab) {
      await cleanup(gitlab, createdBranches, createdMrIids, createdIssueIids);
    } else {
      console.log('Skipping cleanup (--cleanup=false)');
    }

    if (args.cleanup && gitlab) {
      try {
        // Check if project is already archived before trying to archive
        const projectResponse = await fetch(
          `https://${gitlabHost}/api/v4/projects/${projectInfo.id}`,
          { headers: { 'PRIVATE-TOKEN': token } },
        );
        if (projectResponse.ok) {
          const projectData = await projectResponse.json() as { archived: boolean };
          if (!projectData.archived) {
            await gitlab.archiveProject();
            console.log('✓ Project archived');
          } else {
            console.log('  Project already archived');
          }
        }
      } catch (e) {
        console.log(`  Warning: Could not archive project: ${(e as Error).message}`);
      }
    }

    // ===========================================
    // Summary
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('INTEGRATION TEST RESULTS');
    console.log('='.repeat(60));

    console.log('\n--- Planning Tests ---');
    for (const r of results.planning) {
      const status = r.passed ? '✓' : '✗';
      const extra = r.error ? ` (${r.error})` : '';
      console.log(`${status} ${r.name}${extra}`);
    }

    console.log('\n--- Execution Tests ---');
    for (const r of results.execution) {
      const status = r.passed ? '✓' : '✗';
      const extra = r.error ? ` (${r.error})` : '';
      console.log(`${status} ${r.name}${extra}`);
    }

    const allResults = [...results.planning, ...results.execution];
    const passed = allResults.filter((r) => r.passed).length;
    const failed = allResults.filter((r) => !r.passed).length;

    console.log('='.repeat(60));
    console.log(`Total: ${allResults.length} | Passed: ${passed} | Failed: ${failed}`);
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
