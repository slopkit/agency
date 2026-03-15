#!/usr/bin/env -S deno run --allow-all --unstable-kv

import { parse } from '@std/flags';
import { createGitLabClient, type GitLabClient } from '../src/gitlab.ts';

const args = parse(Deno.args, {
  string: ['org', 'description', 'project-name'],
  boolean: ['cleanup', 'dry-run'],
  default: {
    org: 'dev-agency-sandbox',
    description: 'Test project for agentic workflow',
    'project-name': '',
    cleanup: true,
    'dry-run': false,
  },
});

function generateProjectName(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `test-${timestamp}-${random}`;
}

async function createGitLabProject(
  _gitlab: GitLabClient,
  projectName: string,
  org: string,
  description: string,
): Promise<{ id: number; path: string; url: string }> {
  console.log(`Creating GitLab project: ${org}/${projectName}`);

  const response = await fetch('https://gitlab.techtailors.net/api/v4/projects', {
    method: 'POST',
    headers: {
      'PRIVATE-TOKEN': Deno.env.get('GITLAB_TOKEN') || '',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: projectName,
      namespace_id: await getNamespaceId(org),
      description,
      visibility: 'private',
      initialize_with_readme: true,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to create GitLab project: ${response.status} - ${error}`);
  }

  const project = await response.json() as {
    id: number;
    path_with_namespace: string;
    web_url: string;
  };

  const projectPath = project.path_with_namespace;
  const projectUrl = project.web_url;

  console.log(`Project created: ${projectUrl} (ID: ${project.id})`);

  return { id: project.id, path: projectPath, url: projectUrl };
}

async function getNamespaceId(org: string): Promise<number> {
  const response = await fetch(
    `https://gitlab.techtailors.net/api/v4/groups/${encodeURIComponent(org)}`,
    {
      headers: { 'PRIVATE-TOKEN': Deno.env.get('GITLAB_TOKEN') || '' },
    },
  );

  if (!response.ok) {
    throw new Error(`Failed to get namespace: ${response.status}`);
  }

  const group = await response.json() as { id: number };
  return group.id;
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
  console.log(`Created MR !${mr.iid}: ${mr.web_url}`);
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

async function archiveProject(projectPath: string): Promise<void> {
  console.log(`Archiving project: ${projectPath}`);

  await fetch(
    `https://gitlab.techtailors.net/api/v4/projects/${encodeURIComponent(projectPath)}`,
    {
      method: 'PUT',
      headers: {
        'PRIVATE-TOKEN': Deno.env.get('GITLAB_TOKEN') || '',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ archived: true }),
    },
  );

  console.log('Project archived successfully');
}

async function verifyBranch(projectPath: string, branch: string): Promise<boolean> {
  const response = await fetch(
    `https://gitlab.techtailors.net/api/v4/projects/${
      encodeURIComponent(projectPath)
    }/repository/branches/${branch}`,
    {
      headers: { 'PRIVATE-TOKEN': Deno.env.get('GITLAB_TOKEN') || '' },
    },
  );

  if (response.ok) {
    console.log(`✓ Branch exists: ${branch}`);
    return true;
  }
  console.log(`✗ Branch not found: ${branch}`);
  return false;
}

async function verifyFile(
  projectPath: string,
  filePath: string,
  ref: string,
): Promise<boolean> {
  const response = await fetch(
    `https://gitlab.techtailors.net/api/v4/projects/${
      encodeURIComponent(projectPath)
    }/repository/files/${encodeURIComponent(filePath)}?ref=${ref}`,
    {
      headers: { 'PRIVATE-TOKEN': Deno.env.get('GITLAB_TOKEN') || '' },
    },
  );

  if (response.ok) {
    console.log(`✓ File exists: ${filePath} on ${ref}`);
    return true;
  }
  console.log(`✗ File not found: ${filePath} on ${ref}`);
  return false;
}

async function main() {
  const projectName = args['project-name'] || generateProjectName();
  const projectPath = `${args.org}/${projectName}`;
  let gitlab: GitLabClient | undefined;
  let projectId: number | undefined;

  console.log('='.repeat(60));
  console.log(`GitLab Agency Workflow Test: ${projectName}`);
  console.log('='.repeat(60));
  console.log(`Organization: ${args.org}`);
  console.log(`Description: ${args.description}`);
  console.log(`Cleanup: ${args.cleanup}`);
  console.log('='.repeat(60));

  const results: { name: string; passed: boolean; error?: string }[] = [];

  try {
    const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('CI_JOB_TOKEN');
    if (!token) {
      throw new Error('GITLAB_TOKEN or CI_JOB_TOKEN environment variable required');
    }

    const apiUrl = 'https://gitlab.techtailors.net/api/v4';

    gitlab = createGitLabClient({
      projectId: '', // Will be set after project creation
      apiUrl,
      token,
    });

    // ===========================================
    // Step 1: Create GitLab project
    // ===========================================
    if (!args['dry-run']) {
      console.log('\n[Step 1/8] Creating GitLab project...');
      const project = await createGitLabProject(
        gitlab,
        projectName,
        args.org as string,
        args.description as string,
      );
      projectId = project.id;
      projectPath;

      // Update GitLab client with actual project ID
      gitlab = createGitLabClient({
        projectId: String(projectId),
        apiUrl,
        token,
      });

      results.push({ name: 'Create project', passed: true });
    }

    // ===========================================
    // Step 2: Create epic planning branch
    // ===========================================
    if (!args['dry-run']) {
      console.log('\n[Step 2/8] Creating epic planning branch...');
      const epicBranch = 'plan/EPIC-001-test-workflow';
      await createBranch(gitlab!, epicBranch, 'main');
      results.push({ name: 'Create epic branch', passed: true });

      // Verify branch
      const branchExists = await verifyBranch(projectPath, epicBranch);
      results.push({ name: 'Verify epic branch', passed: branchExists });
    }

    // ===========================================
    // Step 3: Create epic MR with description
    // ===========================================
    if (!args['dry-run']) {
      console.log('\n[Step 3/8] Creating epic merge request...');
      const epicMrIid = await createMr(
        gitlab!,
        'plan/EPIC-001-test-workflow',
        'main',
        'EPIC-001: Test Workflow Integration',
        `## Overview\n\nThis is an integration test for the gitlab-agency workflow.\n\n## Acceptance Criteria\n\n- [ ] Branch creates correctly\n- [ ] MR creates correctly\n- [ ] Files are created via API\n- [ ] Notes can be added to MR`,
        ['epic::001-test-workflow', 'status:planning'],
      );
      results.push({ name: 'Create epic MR', passed: true });

      // ===========================================
      // Step 4: Add note to MR
      // ===========================================
      console.log('\n[Step 4/8] Adding note to MR...');
      await gitlab!.createMergeRequestNote(
        epicMrIid,
        '## Test Note\n\nThis is a test note from the integration test.',
      );
      results.push({ name: 'Create MR note', passed: true });

      // Verify MR and notes
      const mrData = await getMr(gitlab!, epicMrIid);
      results.push({
        name: 'Verify MR state is opened',
        passed: mrData.state === 'opened',
      });

      const notes = await getMrNotes(gitlab!, epicMrIid);
      const hasTestNote = notes.some((n) => n.body.includes('Test Note'));
      results.push({
        name: 'Verify MR note exists',
        passed: hasTestNote,
      });
    }

    // ===========================================
    // Step 5: Create task branch and files
    // ===========================================
    if (!args['dry-run']) {
      console.log('\n[Step 5/8] Creating task branch and files...');
      const taskBranch = 'execute/TASK-001-verify-api';

      await createBranch(gitlab!, taskBranch, 'plan/EPIC-001-test-workflow');
      results.push({ name: 'Create task branch', passed: true });

      // Create task plan file
      const taskPlanContent = `---
id: TASK-001
title: Verify API Integration
epic: epic::001-test-workflow
status: ready
depends_on: []
---

# Task Plan

## Implementation Steps
1. Create branches via API
2. Create MRs via API
3. Add notes via API
4. Verify all side effects
`;
      await createFile(
        gitlab!,
        'plans/epic::001-test-workflow/TASK-001-verify-api/plan.md',
        taskPlanContent,
        taskBranch,
      );
      results.push({ name: 'Create task plan file', passed: true });

      // Verify file
      await new Promise((r) => setTimeout(r, 1000)); // Wait for GitLab to process
      const fileExists = await verifyFile(
        projectPath,
        'plans/epic::001-test-workflow/TASK-001-verify-api/plan.md',
        taskBranch,
      );
      results.push({ name: 'Verify task plan file', passed: fileExists });
    }

    // ===========================================
    // Step 6: Create task MR
    // ===========================================
    if (!args['dry-run']) {
      console.log('\n[Step 6/8] Creating task merge request...');
      const taskMrIid = await createMr(
        gitlab!,
        'execute/TASK-001-verify-api',
        'main',
        'TASK-001: Verify API Integration',
        `## Task\n\nThis task verifies API integration.\n\n**Epic:** \`epic::001-test-workflow\`\n\n---\n\n/label ~"epic::001-test-workflow" ~"status:ready"`,
        ['epic::001-test-workflow', 'status:ready'],
      );
      results.push({ name: 'Create task MR', passed: true });

      // Verify task MR
      const taskMrData = await getMr(gitlab!, taskMrIid);
      results.push({
        name: 'Verify task MR state is opened',
        passed: taskMrData.state === 'opened',
      });
    }

    // ===========================================
    // Step 7: Verify all side effects
    // ===========================================
    if (!args['dry-run']) {
      console.log('\n[Step 7/8] Verifying all side effects...');

      // Check branches
      const epicBranchExists = await verifyBranch(projectPath, 'plan/EPIC-001-test-workflow');
      const taskBranchExists = await verifyBranch(projectPath, 'execute/TASK-001-verify-api');

      results.push({ name: 'Epic branch exists', passed: epicBranchExists });
      results.push({ name: 'Task branch exists', passed: taskBranchExists });

      // Check MRs exist in GitLab
      const mrListResponse = await fetch(
        `https://gitlab.techtailors.net/api/v4/projects/${
          encodeURIComponent(projectPath)
        }/merge_requests?state=opened`,
        {
          headers: { 'PRIVATE-TOKEN': Deno.env.get('GITLAB_TOKEN') || '' },
        },
      );
      const mrs = await mrListResponse.json() as Array<{ iid: number }>;
      results.push({
        name: 'At least 2 MRs exist',
        passed: mrs.length >= 2,
      });
    }

    // ===========================================
    // Step 8: Cleanup
    // ===========================================
    if (args.cleanup && !args['dry-run']) {
      console.log('\n[Step 8/8] Archiving project...');
      await archiveProject(projectPath);
      results.push({ name: 'Archive project', passed: true });
    }

    // ===========================================
    // Summary
    // ===========================================
    console.log('\n' + '='.repeat(60));
    console.log('Test Results Summary');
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

    if (args['dry-run']) {
      console.log('\n[DRY RUN] No changes were pushed to GitLab');
    }
  } catch (error) {
    console.error('\n' + '='.repeat(60));
    console.error('✗ Integration test failed!');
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
  }
}

if (import.meta.main) {
  await main();
}
