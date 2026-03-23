import type { AgentConfig, AgentResult } from './types.ts';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';
import { log, logError } from './log.ts';
import { opencodeHarness } from './agent/opencode.ts';
import type { AgentModelConfig, AgentFormatConfig } from './agent/types.ts';
import { cloneRepository, pushChanges } from './clone-client.ts';

const DEFAULT_HARNESS = opencodeHarness;

export { initializeAgent, shutdownAgent } from './agent/opencode.ts';
export { cloneRepository, pushChanges } from './clone-client.ts';

export interface RemoteWorkspace {
  directory: string;
  branch: string;
  repositoryUrl: string;
}

export async function prepareRemoteWorkspace(
  repositoryUrl: string,
  branch?: string,
  username?: string,
  password?: string,
): Promise<RemoteWorkspace> {
  const step = 'agent/workspace';
  log(step, 'Preparing remote workspace', {
    repositoryUrl,
    branch,
    username: username ? '(provided)' : '(none)',
  });

  const result = await cloneRepository({ repositoryUrl, branch, username, password });

  if (!result.success) {
    throw new Error(`Failed to prepare workspace: ${result.error}`);
  }

  log(step, 'Remote workspace prepared', { directory: result.directory });

  return {
    directory: result.directory,
    branch: branch || 'main',
    repositoryUrl,
  };
}

export async function pushRemoteWorkspace(
  workspace: RemoteWorkspace,
  message: string,
  authorName?: string,
  authorEmail?: string,
): Promise<void> {
  const step = 'agent/workspace-push';
  log(step, 'Pushing changes from remote workspace', {
    directory: workspace.directory,
    branch: workspace.branch,
  });

  const result = await pushChanges({
    directory: workspace.directory,
    branch: workspace.branch,
    message,
    authorName,
    authorEmail,
  });

  if (!result.success) {
    throw new Error(`Failed to push changes: ${result.error}`);
  }

  log(step, 'Changes pushed successfully');
}

function getHarness(config?: { directory?: string }): typeof DEFAULT_HARNESS {
  if (!DEFAULT_HARNESS.isInitialized()) {
    DEFAULT_HARNESS.initialize({ directory: config?.directory });
  }
  return DEFAULT_HARNESS;
}

async function saveArtifact(sessionId: string, data: Record<string, unknown>): Promise<void> {
  const step = 'agent/artifact';
  const artifactsDir = join(Deno.cwd(), 'artifacts');

  try {
    log(step, 'Creating artifacts directory', { path: artifactsDir });
    await ensureDir(artifactsDir);
  } catch (error) {
    logError(step, 'Failed to create artifacts directory', error);
    throw error;
  }

  const artifactPath = join(artifactsDir, `${sessionId}.json`);
  try {
    log(step, 'Writing artifact file', { path: artifactPath });
    await Deno.writeTextFile(
      artifactPath,
      JSON.stringify({ ...data, sessionId, timestamp: new Date().toISOString() }, null, 2),
    );
    log(step, 'Artifact file written', { path: artifactPath });
  } catch (error) {
    logError(step, 'Failed to write artifact file', {
      error: error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : String(error),
      path: artifactPath,
    });
  }
}

export async function getOrCreateSession(
  sessionId?: string,
  title?: string,
  config?: { directory?: string },
): Promise<string> {
  const step = 'agent/session';
  log(step, 'Getting or creating session', { sessionId, title });
  const harness = getHarness(config);
  const session = await harness.getOrCreateSession(sessionId, title);
  log(step, 'Session ready', { sessionId: session.id });
  return session.id;
}

export async function runAgent(config: AgentConfig): Promise<AgentResult> {
  const step = 'agent/run';
  log(step, 'Starting runAgent', { config });

  const harness = getHarness({ directory: config.directory });
  let promptContent: string;

  try {
    log(step, 'Reading prompt file', { path: config.promptFile });
    promptContent = await Deno.readTextFile(config.promptFile);
    log(step, 'Prompt file read', {
      path: config.promptFile,
      length: promptContent.length,
      preview: promptContent.substring(0, 200) + (promptContent.length > 200 ? '...' : ''),
    });
  } catch (error) {
    logError(step, 'Failed to read prompt file', {
      error: error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : String(error),
      path: config.promptFile,
    });
    throw error;
  }

  const sessionId = await getOrCreateSession(config.sessionId, `Agent: ${config.promptFile}`, {
    directory: config.directory,
  });

  const model: AgentModelConfig | undefined = config.model
    ? { provider: config.provider, model: config.model }
    : undefined;

  const format = config.format;

  try {
    const result = await harness.sendPrompt(sessionId, promptContent, model, format);

    await saveArtifact(sessionId, {
      promptFile: config.promptFile,
      messages: result.messages,
    });

    log(step, 'runAgent completed', {
      sessionId,
      responseLength: result.response.length,
      messageCount: result.messages.length,
    });

    return {
      sessionId,
      response: result.response,
      messages: result.messages,
    };
  } catch (error) {
    logError(step, 'Failed during runAgent', error);
    throw error;
  }
}

export async function resumeAgent(
  sessionId: string | undefined,
  newPrompt: string,
  config?: { model?: string; provider?: string; directory?: string },
): Promise<AgentResult> {
  const step = 'agent/resume';
  log(step, 'Starting resumeAgent', { sessionId, promptLength: newPrompt.length, config });

  const harness = getHarness({ directory: config?.directory });
  const actualSessionId = await getOrCreateSession(sessionId, 'Resumed Session', {
    directory: config?.directory,
  });

  const model: AgentModelConfig | undefined = config?.model
    ? { provider: config.provider, model: config.model }
    : undefined;

  try {
    const result = await harness.sendPrompt(actualSessionId, newPrompt, model);

    await saveArtifact(actualSessionId, {
      messages: result.messages,
    });

    log(step, 'resumeAgent completed', {
      sessionId: actualSessionId,
      responseLength: result.response.length,
      messageCount: result.messages.length,
    });

    return {
      sessionId: actualSessionId,
      response: result.response,
      messages: result.messages,
    };
  } catch (error) {
    logError(step, 'Failed during resumeAgent', error);
    throw error;
  }
}

export async function loadContextFromArtifact(sessionId: string): Promise<unknown[]> {
  const step = 'agent/loadContext';
  log(step, 'Loading context from artifact', { sessionId });

  const artifactPath = join(Deno.cwd(), 'artifacts', `${sessionId}.json`);

  try {
    log(step, 'Reading artifact file', { path: artifactPath });
    const content = await Deno.readTextFile(artifactPath);
    const data = JSON.parse(content);
    log(step, 'Context loaded', {
      sessionId,
      messageCount: data.messages?.length || 0,
    });
    return data.messages || [];
  } catch (error) {
    logError(step, 'Failed to load context from artifact (returning empty array)', {
      error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
      sessionId,
      path: artifactPath,
    });
    return [];
  }
}
