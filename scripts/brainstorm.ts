#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-env

import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { runAgent } from '../src/agent.ts';
import { prompts } from '../src/prompts.ts';
import { loadConfig, getProjectDir, getGitLabAgencyDir } from '../src/config.ts';

async function runBrainstorm() {
  const projectDir = getProjectDir();
  const agencyDir = getGitLabAgencyDir();
  const config = await loadConfig();
  
  console.log(`Starting brainstorming session for project: ${config.name}`);
  
  const plansDir = join(projectDir, 'plans');
  const artifactsDir = join(projectDir, 'artifacts');
  
  await ensureDir(plansDir);
  await ensureDir(artifactsDir);
  
  const prompt = await prompts.buildPrompt('brainstorm', {
    projectName: config.name,
    projectDescription: config.description,
    globalPrompt: config.globalPrompt,
  });
  
  const tempPromptPath = join(artifactsDir, 'brainstorm-prompt.md');
  await Deno.writeTextFile(tempPromptPath, prompt);
  
  console.log('Launching brainstorming agent...');
  console.log('---');
  console.log('This is an interactive session. Describe your project expectations and ideas.');
  console.log('The agent will help you create epics and tasks for the project.');
  console.log('---');
  
  const result = await runAgent({
    promptFile: tempPromptPath,
    model: config.opencode.model,
    provider: config.opencode.provider,
  });
  
  const brainstormPath = join(plansDir, 'brainstorm.md');
  await Deno.writeTextFile(brainstormPath, result.response);
  
  console.log(`Brainstorm complete. Session saved to: ${brainstormPath}`);
  
  await prompts.buildPrompt('summarize', {
    projectName: config.name,
    sessionContext: result.response,
  }).then(async (summarizePrompt) => {
    const tempSummarizePath = join(artifactsDir, 'summarize-prompt.md');
    await Deno.writeTextFile(tempSummarizePath, summarizePrompt);
    
    const summaryResult = await runAgent({
      promptFile: tempSummarizePath,
      model: config.opencode.model,
      provider: config.opencode.provider,
    });
    
    const summaryPath = join(plansDir, 'summary.md');
    await Deno.writeTextFile(summaryPath, summaryResult.response);
    
    console.log(`Summary saved to: ${summaryPath}`);
  });
}

if (import.meta.main) {
  await runBrainstorm();
}