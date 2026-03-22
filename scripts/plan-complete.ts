#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { loadTaskFile, parseFrontmatter, serializeFrontmatter } from '../src/prompts.ts';
import { getBranchName, getMergeRequestIid, getProjectDir } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { parseBranchName } from '../src/types.ts';
import { formatDate } from '../src/templates.ts';
import { log } from '../src/log.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'issue-iid'],
  default: { 'mr-iid': '', 'issue-iid': '' },
});

async function runPlanComplete() {
  const step = 'plan-complete';
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();

  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const branch = getBranchName();

  log(step, 'Starting plan completion workflow', { mrIid, branch });

  const branchInfo = parseBranchName(branch);

  if (!branchInfo || branchInfo.entityType !== 'task') {
    log(step, 'Invalid task branch name', { branch });
    Deno.exit(1);
  }

  const taskId = branchInfo.id;
  log(step, 'Task identified', { taskId });

  const taskFile = await loadTaskFile(taskId);
  const taskTitle = (taskFile.frontmatter.title as string) || taskId;
  const taskDescription = taskFile.content;
  const taskDependsOn = (taskFile.frontmatter.depends_on as string[]) || [];
  const epicLabel = taskFile.epicLabel;

  const mr = await gitlab.getMergeRequestChanges(mrIid);
  const planContent = mr.changes ? (mr.changes as { plans?: string }).plans : null;

  const planPath = join(projectDir, 'plans', epicLabel, taskId, 'plan.md');
  let planMarkdown = '';

  try {
    const fileContent = await gitlab.getFile(`plans/${epicLabel}/${taskId}/plan.md`, branch);
    planMarkdown = new TextDecoder().decode(
      Uint8Array.from(atob(fileContent.content), (c) => c.charCodeAt(0)),
    );
  } catch {
    log(step, 'Could not read plan.md from branch, using MR description');
    planMarkdown = mr.description || '';
  }

  const planSection = extractPlanSection(planMarkdown);
  const newDescription = buildTaskDescription(taskId, taskTitle, planSection);

  const updatedFrontmatter = {
    ...taskFile.frontmatter,
    status: 'implementing',
    description: planSection || taskDescription,
    planned: formatDate(),
  };

  const updatedContent = serializeFrontmatter(updatedFrontmatter, newDescription);

  const taskDir = join(projectDir, 'plans', epicLabel, taskId);
  await ensureDir(taskDir);

  const finalPlanPath = join(taskDir, 'plan-final.md');
  await Deno.writeTextFile(finalPlanPath, updatedContent);
  log(step, 'Wrote final plan file', { path: finalPlanPath });

  const newLabels = ['status::implementing'];

  const issueIid = parseInt(args['issue-iid'] || '0', 10);
  if (issueIid > 0) {
    await gitlab.updateIssue(issueIid, {
      labels: newLabels,
      description: newDescription,
    });
    log(step, 'Updated issue status to implementing', { issueIid });
  }

  await gitlab.updateMergeRequest(mrIid, {
    labels: newLabels,
  });
  log(step, 'Updated MR status to implementing', { mrIid });

  log(step, 'Plan completion workflow completed', { taskId });
}

function extractPlanSection(markdown: string): string {
  const lines = markdown.split('\n');
  const startIndex = lines.findIndex((line) =>
    line.startsWith('## Planning Response') ||
    line.startsWith('## Implementation Plan') ||
    line.startsWith('## Plan')
  );

  if (startIndex === -1) {
    return markdown;
  }

  return lines.slice(startIndex).join('\n').trim();
}

function buildTaskDescription(taskId: string, taskTitle: string, planContent: string): string {
  return `# Task: ${taskTitle}

${planContent}

---

_This task is ready for implementation._
`;
}

if (import.meta.main) {
  await runPlanComplete();
}
