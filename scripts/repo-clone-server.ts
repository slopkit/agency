#!/usr/bin/env -S deno run --allow-net --allow-run --allow-read --allow-write --allow-env

import type { CloneRequest, CloneResponse, PushRequest, PushResponse } from '../src/types.ts';

const CLONE_SECRET = Deno.env.get('CLONE_SECRET') || '';
const WORKSPACE_BASE = Deno.env.get('WORKSPACE_BASE') || '/home/opencode/workspaces';
const PORT = parseInt(Deno.env.get('CLONE_SERVER_PORT') || '8080', 10);
const BASE_PATH = Deno.env.get('CLONE_BASE_PATH') || '/clone';

function authenticate(request: Request): boolean {
  if (!CLONE_SECRET) {
    return true;
  }
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) {
    return false;
  }
  const token = authHeader.replace(/^Bearer\s+/i, '');
  return token === CLONE_SECRET;
}

function buildAuthUrl(url: string, username?: string, password?: string): string {
  if (!username || !password) {
    return url;
  }
  try {
    const parsed = new URL(url);
    parsed.username = username;
    parsed.password = password;
    return parsed.toString();
  } catch {
    return url;
  }
}

async function cloneRepository(req: CloneRequest): Promise<CloneResponse> {
  const step = 'repo-clone-server/clone';
  const directory = req.directory ||
    `${WORKSPACE_BASE}/${Date.now()}-${Math.random().toString(36).slice(2)}`;

  try {
    await Deno.mkdir(directory, { recursive: true });
    log(step, 'Created directory', { directory });

    const cloneUrl = buildAuthUrl(req.repositoryUrl, req.username, req.password);
    log(step, 'Cloning repository', {
      url: req.repositoryUrl,
      branch: req.branch,
      hasUsername: !!req.username,
      hasPassword: !!req.password,
      authUrl: cloneUrl.replace(/:[^:@]+@/, ':***@'),
    });

    const cloneArgs = ['clone', '--depth', '1'];
    if (req.branch) {
      cloneArgs.push('--branch', req.branch);
    }
    if (req.commit) {
      cloneArgs.push('--single-branch');
    }
    cloneArgs.push(cloneUrl, directory);

    const cloneResult = await runGit(cloneArgs);
    if (!cloneResult.success) {
      throw new Error(`Clone failed: ${cloneResult.error}`);
    }

    log(step, 'Repository cloned', { directory });

    if (req.commit) {
      const checkoutResult = await runGit(['checkout', req.commit], directory);
      if (!checkoutResult.success) {
        throw new Error(`Checkout failed: ${checkoutResult.error}`);
      }
      log(step, 'Checked out commit', { commit: req.commit });
    }

    return { success: true, directory };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logError(step, 'Clone failed', { error: errorMessage, directory });
    try {
      await Deno.remove(directory, { recursive: true });
    } catch (cleanupError) {
      logError(step, 'Failed to cleanup directory', { directory, error: String(cleanupError) });
    }
    return { success: false, directory: '', error: errorMessage };
  }
}

async function pushChanges(req: PushRequest): Promise<PushResponse> {
  const step = 'repo-clone-server/push';

  try {
    log(step, 'Pushing changes', { directory: req.directory, branch: req.branch });

    const authorEmail = req.authorEmail || 'agent@wito.dev';
    const authorName = req.authorName || 'Don Agent';

    const configEmailResult = await runGit(
      ['config', 'user.email', authorEmail],
      req.directory,
    );
    if (!configEmailResult.success) {
      throw new Error(`Git config email failed: ${configEmailResult.error}`);
    }

    const configNameResult = await runGit(
      ['config', 'user.name', authorName],
      req.directory,
    );
    if (!configNameResult.success) {
      throw new Error(`Git config name failed: ${configNameResult.error}`);
    }

    const addResult = await runGit(['add', '-A'], req.directory);
    if (!addResult.success) {
      throw new Error(`Git add failed: ${addResult.error}`);
    }

    const statusResult = await runGit(['status', '--porcelain'], req.directory);
    if (!statusResult.success) {
      throw new Error(`Git status failed: ${statusResult.error}`);
    }

    log(step, 'Git status output', { output: statusResult.output });

    if (statusResult.output.trim() === '') {
      log(step, 'No changes to commit');
      return { success: true };
    }

    log(step, 'Changes detected', { changes: statusResult.output });

    const commitResult = await runGit(['commit', '-m', req.message], req.directory);
    if (!commitResult.success) {
      throw new Error(`Commit failed: ${commitResult.error}`);
    }

    const pushResult = await runGit(['push', 'origin', `HEAD:${req.branch}`], req.directory);
    if (!pushResult.success) {
      throw new Error(`Push failed: ${pushResult.error}`);
    }

    log(step, 'Changes pushed successfully');
    return { success: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logError(step, 'Push failed', { error: errorMessage, directory: req.directory });
    return { success: false, error: errorMessage };
  }
}

async function runGit(
  args: string[],
  cwd?: string,
): Promise<{ success: boolean; output: string; error: string }> {
  try {
    const cmd = new Deno.Command('git', {
      args,
      cwd,
      stdout: 'piped',
      stderr: 'piped',
    });

    const result = await cmd.output();
    const stdout = new TextDecoder().decode(result.stdout);
    const stderr = new TextDecoder().decode(result.stderr);

    return {
      success: result.code === 0,
      output: stdout,
      error: result.code !== 0 ? stderr : '',
    };
  } catch (error) {
    return {
      success: false,
      output: '',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function logError(step: string, message: string, data?: unknown): void {
  console.error(
    `[${new Date().toISOString()}] [${step}] ${message}`,
    data ? JSON.stringify(data) : '',
  );
}

async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!authenticate(request)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const body = await request.json();

    if (url.pathname === `${BASE_PATH}/clone` || url.pathname === '/clone') {
      const result = await cloneRepository(body as CloneRequest);
      return new Response(JSON.stringify(result), {
        status: result.success ? 200 : 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === `${BASE_PATH}/push` || url.pathname === '/push') {
      const result = await pushChanges(body as PushRequest);
      return new Response(JSON.stringify(result), {
        status: result.success ? 200 : 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

function log(step: string, message: string, data?: unknown): void {
  console.log(
    `[${new Date().toISOString()}] [${step}] ${message}`,
    data ? JSON.stringify(data) : '',
  );
}

log('repo-clone-server', 'Starting server', {
  port: PORT,
  basePath: BASE_PATH,
  workspace: WORKSPACE_BASE,
});

Deno.serve({ port: PORT }, handleRequest);
