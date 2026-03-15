#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-env

import { parse } from '@std/flags';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { runAgent, loadContextFromArtifact } from '../src/agent.ts';
import { buildPrompt, loadTaskFile } from '../src/prompts.ts';
import { loadConfig, getProjectDir, getMergeRequestIid, getBranchName } from '../src/config.ts';
import { createGitLabClient } from '../src/gitlab.ts';
import { parseBranchName } from '../src/types.ts';
import { renderTemplateFile, formatDate } from '../src/templates.ts';

const args = parse(Deno.args, {
  string: ['mr-iid', 'session-id'],
  boolean: ['resume'],
  default: { 'mr-iid': '', 'session-id': '', 'resume': false },
});

async function runTaskExec() {
  const config = await loadConfig();
  const gitlab = createGitLabClient();
  const projectDir = getProjectDir();
  
  const mrIid = args['mr-iid'] ? parseInt(args['mr-iid'], 10) : getMergeRequestIid();
  const branch = getBranchName();
  
  console.log(`Processing task execution for MR: !${mrIid}`);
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
  
  const planPath = join(projectDir, 'plans', taskFile.epicLabel, taskId, 'plan.md');
  let planContent = taskFile.content;
  try {
    planContent = await Deno.readTextFile(planPath);
  } catch {
    // Plan file doesn't exist yet
  }
  
  const previousTasks: Array<{ id: string; summary: string; status: string }> = [];
  
  const prompt = await buildPrompt('task-exec', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
    task: {
      id: taskId,
      title: taskTitle,
      epic: taskFile.epicLabel,
      description: taskDescription,
      plan: planContent,
      depends_on: taskDependsOn,
    },
    previousTasks,
    comment: recentComments,
    sessionContext,
  });
  
  const artifactsDir = join(projectDir, 'artifacts');
  await ensureDir(artifactsDir);
  
  const tempPromptPath = join(artifactsDir, `task-exec-${taskId}-${Date.now()}.md`);
  await Deno.writeTextFile(tempPromptPath, prompt);
  
  console.log('Running task execution agent...');
  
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
  const startDate = formatDate();
  
  if (blockedMatch) {
const noteContent = await renderTemplateFile('notes/mr-agent-output.md', {
      AGENT_TYPE: 'Task Execution',
      AGENT_OUTPUT: `${result.response}\n\n**Status:** \`blocked\`\n\nPlease reply to this comment to resume the agent.`,
      SESSION_ID: result.sessionId,
      BLOCKED: true,
    });
    
    await gitlab.createMergeRequestNote(mrIid, noteContent);
    
    const taskDir = join(projectDir, 'plans', taskFile.epicLabel, taskId);
    const execPath = join(taskDir, 'execution.md');
    
    const execContent = await renderTemplateFile('files/task-execution-blocked.md', {
      TASK_ID: taskId,
      START_DATE: startDate,
      BLOCKER_DESCRIPTION: result.response,
      SESSION_ID: result.sessionId,
    });
    
    await Deno.writeTextFile(execPath, execContent);
    
    console.log(`Task marked as blocked. Session ID: ${result.sessionId}`);
    Deno.exit(1);
  }
  
  const taskDir = join(projectDir, 'plans', taskFile.epicLabel, taskId);
  await ensureDir(taskDir);
  
  const execPath = join(taskDir, 'execution.md');
  
  const execContent = await renderTemplateFile('files/task-execution-active.md', {
    TASK_ID: taskId,
    START_DATE: startDate,
    CHANGES_MADE: result.response,
    SESSION_ID: result.sessionId,
  });
  
  await Deno.writeTextFile(execPath, execContent);
  
  const noteContent = await renderTemplateFile('notes/mr-agent-output.md', {
    AGENT_TYPE: 'Task Execution Progress',
    AGENT_OUTPUT: result.response,
    SESSION_ID: result.sessionId,
    BLOCKED: false,
  });
  
  await gitlab.createMergeRequestNote(mrIid, noteContent);
  
  console.log(`Task execution logged. Session: ${result.sessionId}`);
}

if (import.meta.main) {
  await runTaskExec();
}