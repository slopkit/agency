#!/usr/bin/env -S deno run --allow-all

/**
 * Cleanup old test projects by archiving them
 *
 * Usage:
 *   deno run --allow-all scripts/cleanup-projects.ts [--older-than-days 3] [--dry-run]
 */

import { parse } from '@std/flags';

const args = parse(Deno.args, {
  default: {
    'older-than-days': '3',
  },
  boolean: ['dry-run'],
});

interface Project {
  id: number;
  name: string;
  path_with_namespace: string;
  archived: boolean;
  created_at: string;
}

async function main() {
  const gitlabHost = Deno.env.get('GITLAB_HOST') || 'gitlab.techtailors.net';
  const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('GITLAB_GROUP_ACCESS_TOKEN');
  const groupPath = Deno.env.get('CLEANUP_GROUP') || 'dev-agency';

  console.log(`GitLab Host: ${gitlabHost}`);
  console.log(`Token set: ${!!token}`);
  console.log(`Token length: ${token?.length ?? 0}`);

  if (!token) {
    console.error('ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set');
    Deno.exit(1);
  }

  const olderThanDays = parseInt(args['older-than-days'] as string);
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);

  console.log(`Cleaning up test projects older than ${olderThanDays} days`);
  console.log(`Cutoff date: ${cutoffDate.toISOString()}`);
  console.log(`Group: ${groupPath}`);
  console.log(`Dry run: ${args['dry-run']}`);
  console.log('='.repeat(60));

  const apiUrl = `https://${gitlabHost}/api/v4`;

  // Get group ID
  console.log(`Fetching group: ${apiUrl}/groups/${encodeURIComponent(groupPath)}`);
  const groupResponse = await fetch(
    `${apiUrl}/groups/${encodeURIComponent(groupPath)}`,
    { headers: { 'PRIVATE-TOKEN': token } },
  );

  if (!groupResponse.ok) {
    const errorBody = await groupResponse.text();
    console.error(`ERROR: Failed to get group: ${groupResponse.status}`);
    console.error(`Response: ${errorBody}`);
    Deno.exit(1);
  }

  const group = await groupResponse.json();
  const groupId = group.id;

  // Fetch all projects in the group
  const projects: Project[] = [];
  let page = 1;

  while (true) {
    const response = await fetch(
      `${apiUrl}/groups/${groupId}/projects?per_page=100&page=${page}&include_subgroups=true`,
      { headers: { 'PRIVATE-TOKEN': token } },
    );

    if (!response.ok) {
      console.error(`ERROR: Failed to fetch projects: ${response.status}`);
      break;
    }

    const batch: Project[] = await response.json();
    if (batch.length === 0) break;

    projects.push(...batch);
    page++;
  }

  console.log(`Found ${projects.length} total projects`);

  // Filter test projects older than cutoff
  const oldTestProjects = projects.filter((p) => {
    if (p.archived) return false;
    if (!p.name.startsWith('test-')) return false;
    const createdAt = new Date(p.created_at);
    return createdAt < cutoffDate;
  });

  console.log(`Found ${oldTestProjects.length} test projects to archive`);

  if (oldTestProjects.length === 0) {
    console.log('Nothing to clean up');
    return;
  }

  let archived = 0;
  let failed = 0;

  for (const project of oldTestProjects) {
    const createdDate = new Date(project.created_at).toISOString().split('T')[0];

    if (args['dry-run']) {
      console.log(
        `[DRY RUN] Would archive: ${project.path_with_namespace} (created: ${createdDate})`,
      );
      continue;
    }

    try {
      const response = await fetch(
        `${apiUrl}/projects/${project.id}/archive`,
        {
          method: 'POST',
          headers: { 'PRIVATE-TOKEN': token },
        },
      );

      if (response.ok) {
        console.log(`✓ Archived: ${project.path_with_namespace} (created: ${createdDate})`);
        archived++;
      } else {
        const error = await response.text();
        console.log(`✗ Failed to archive ${project.path_with_namespace}: ${error}`);
        failed++;
      }
    } catch (e) {
      console.log(`✗ Failed to archive ${project.path_with_namespace}: ${(e as Error).message}`);
      failed++;
    }
  }

  console.log('='.repeat(60));
  console.log(`Done: ${archived} archived, ${failed} failed`);
}

main();
