#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { runAgent, loadContextFromArtifact } from '../src/agent.ts';
import { buildPrompt, loadTaskFile, serializeFrontmatter } from '../src/prompts.ts';
import { loadConfig, getProjectDir, getMergeRequestIid, getBranchName } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { parseBranchName, STATUS_LABELS } from '../src/types.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'session-id'],
  boolean: ['resume'],
  default: { 'mr-iid': '', 'session-id': '', 'resume': false },
});

async function runTaskPlan() {
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();
  
  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const branch = getBranchName();
  
  console.log(`Processing task plan for MR: !${mrIid}`);
  console.log(`Branch: ${branch}`);
  
  const branchInfo = parseBranchName(branch);
  
  if (!branchInfo || branchInfo.entityType !== 'task') {
    console.error('Invalid task branch name:', branch);
    Deno.exit(1);
  }
  
  const taskId = branchInfo.id;
  console.log(`Task: ${taskId}`);
  
  const mr = await gitlab.getMergeRequest(mrIid);
  const notes = await gitlab.getMergeRequestNotes(mrIid);
  
  const comments = notes.filter(n => n.author.username !== 'gitlab-bot');
  
  let sessionContext = '';
  let sessionId = args['session-id'];
  
  if (args['resume'] && sessionId) {
    const previousMessages = await loadContextFromArtifact(sessionId);
    sessionContext = `Previous session context:\n${JSON.stringify(previousMessages, null, 2)}`;
  }
  
  const recentComments = comments.slice(-5).map(c => `**${c.author.username}**: ${c.body}`).join('\n\n');
  
  const taskFile = await loadTaskFile(taskId);
  const taskTitle = (taskFile.frontmatter.title as string) || taskId;
  const taskDescription = taskFile.content;
  const taskDependsOn = (taskFile.frontmatter.depends_on as string[]) || [];
  
  const previousTasks: Array<{ id: string; summary: string; status: string }> = [];
  
  const prompt = await buildPrompt('task-plan', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    task: {
      id: taskId,
      title: taskTitle,
      epic: taskFile.epicLabel,
      description: taskDescription,
      depends_on: taskDependsOn,
    },
    previousTasks,
    comment: recentComments,
    sessionContext,
  });
  
  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);
  
  const tempPromptPath = join(artifactsDir, `task-plan-${taskId}-${Date.now()}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);
  
  console.log('Running task planning agent...');
  
  const result = await runAgent({
    promptFile: tempPromptPath,
    sessionId: args['session-id'] || undefined,
    model: config.opencode.model,
    provider: config.opencode.provider,
  });
  
  console.log('\n--- Agent Response ---\n');
  console.log(result.response);
  console.log('\n--- End of Response ---\n');
  
  const blockedMatch = result.response.match(/\[BLOCKED\]|\bBLOCKED\b|blocked due to/i);
  
  if (blockedMatch) {
    const status = 'blocked';
    const statusLabel = STATUS_LABELS[status];
    
    await gitlab.createMergeRequestNote(mrIid, `## Task Planning Blocked\n\n${result.response}\n\n**Status:** \`${status}\`\n**Session ID:** \`${result.sessionId}\`\n\nPlease reply to this comment to resume the agent.`);
    
    taskFile.frontmatter.status = status;
    const updatedContent = serializeFrontmatter(taskFile.frontmatter, taskFile.content);
    
    const taskDir = join(projectDir, 'plans', taskFile.epicLabel, taskId);
    const planPath = join(taskDir, 'plan.md');
    await Deno.writeTextFile(planPath, updatedContent);
    
    console.log(`Task marked as blocked. Session ID: ${result.sessionId}`);
    Deno.exit(1);
  }
  
  await gitlab.createMergeRequestNote(mrIid, `## Task Planning Agent Output\n\n${result.response}\n\n**Session ID:** \`${result.sessionId}\``);
  
  console.log(`Task planning complete. Session: ${result.sessionId}`);
}

if (import.meta.main) {
  await runTaskPlan();
}