import type { CloneRequest, CloneResponse, PushRequest, PushResponse } from './types.ts';
import { getCloneServerUrl } from './config.ts';
import { log, logError } from './log.ts';

const CLONE_SERVER_URL = getCloneServerUrl();
const CLONE_SECRET = Deno.env.get('CLONE_SECRET') || '';

function stringifyError(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export async function cloneRepository(request: CloneRequest): Promise<CloneResponse> {
  const step = 'clone-client/clone';
  log(step, 'Requesting repository clone', {
    url: request.repositoryUrl,
    branch: request.branch,
    commit: request.commit,
    hasUsername: !!request.username,
    hasPassword: !!request.password,
  });

  try {
    const response = await fetch(`${CLONE_SERVER_URL}/clone`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(CLONE_SECRET ? { 'Authorization': `Bearer ${CLONE_SECRET}` } : {}),
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const text = await response.text();
      const errorMessage = `Clone server error (${response.status}): ${text}`;
      logError(step, 'Clone request failed', { error: errorMessage });
      return { success: false, directory: '', error: errorMessage };
    }

    const result: CloneResponse = await response.json();

    if (!result.success) {
      const errorMessage = stringifyError(result.error);
      logError(step, 'Clone request failed', { error: errorMessage });
      return { ...result, error: errorMessage };
    }

    log(step, 'Repository cloned successfully', { directory: result.directory });
    return result;
  } catch (error) {
    const errorMessage = stringifyError(error);
    logError(step, 'Clone request error', { error: errorMessage });
    return { success: false, directory: '', error: errorMessage };
  }
}

export async function pushChanges(request: PushRequest): Promise<PushResponse> {
  const step = 'clone-client/push';
  log(step, 'Requesting push changes', {
    directory: request.directory,
    branch: request.branch,
    message: request.message.substring(0, 50) + '...',
  });

  try {
    const response = await fetch(`${CLONE_SERVER_URL}/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(CLONE_SECRET ? { 'Authorization': `Bearer ${CLONE_SECRET}` } : {}),
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const text = await response.text();
      const errorMessage = `Push server error (${response.status}): ${text}`;
      logError(step, 'Push request failed', { error: errorMessage });
      return { success: false, error: errorMessage };
    }

    const result: PushResponse = await response.json();

    if (!result.success) {
      const errorMessage = stringifyError(result.error);
      logError(step, 'Push request failed', { error: errorMessage });
      return { ...result, error: errorMessage };
    }

    log(step, 'Changes pushed successfully');
    return result;
  } catch (error) {
    const errorMessage = stringifyError(error);
    logError(step, 'Push request error', { error: errorMessage });
    return { success: false, error: errorMessage };
  }
}

export interface Workspace {
  directory: string;
  cleanup: () => Promise<void>;
}

export async function prepareWorkspace(
  repositoryUrl: string,
  branch?: string,
  commit?: string,
  username?: string,
  password?: string,
): Promise<Workspace> {
  const step = 'clone-client/workspace';
  log(step, 'Preparing workspace', { repositoryUrl, branch, commit });

  const result = await cloneRepository({
    repositoryUrl,
    branch,
    commit,
    username,
    password,
  });

  if (!result.success) {
    throw new Error(`Failed to prepare workspace: ${result.error}`);
  }

  log(step, 'Workspace prepared', { directory: result.directory });

  return {
    directory: result.directory,
    cleanup: async () => {
      try {
        await Deno.remove(result.directory, { recursive: true });
        log(step, 'Workspace cleaned up', { directory: result.directory });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logError(step, 'Failed to cleanup workspace', {
          directory: result.directory,
          error: errorMessage,
        });
      }
    },
  };
}
