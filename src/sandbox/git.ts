import { access } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { sandboxLayout } from "./paths.ts";

export type RunCommandOpts = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export type RunCommandResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export type RunCommand = (
  cmd: string,
  args: string[],
  opts?: RunCommandOpts,
) => Promise<RunCommandResult>;

export type EnsureRepoOptions = {
  cloneUrl: string;
  branch: string;
  token: string;
};

export async function defaultRun(
  cmd: string,
  args: string[],
  opts?: RunCommandOpts,
): Promise<RunCommandResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts?.cwd,
      env: opts?.env ?? process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function oauthCloneUrl(httpUrlToRepo: string, token: string): string {
  const url = new URL(httpUrlToRepo);
  url.username = "oauth2";
  url.password = token;
  return url.toString();
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function runChecked(
  run: RunCommand,
  cmd: string,
  args: string[],
  opts?: RunCommandOpts,
): Promise<void> {
  const result = await run(cmd, args, opts);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || "(no output)";
    throw new Error(`git failed (exit ${result.code}): ${detail}`);
  }
}

/**
 * Clone once into `sandboxDir/repo`, else fetch + checkout `branch`.
 * Injectable `run` avoids real network git in tests.
 */
export async function ensureRepo(
  sandboxDir: string,
  options: EnsureRepoOptions,
  run: RunCommand = defaultRun,
): Promise<void> {
  const { repo } = sandboxLayout(sandboxDir);
  const authUrl = oauthCloneUrl(options.cloneUrl, options.token);
  const gitDir = join(repo, ".git");

  if (!(await pathExists(gitDir))) {
    await runChecked(run, "git", [
      "clone",
      "--branch",
      options.branch,
      "--single-branch",
      authUrl,
      repo,
    ]);
    return;
  }

  await runChecked(run, "git", ["fetch", "origin", options.branch], {
    cwd: repo,
  });
  await runChecked(run, "git", ["checkout", options.branch], { cwd: repo });
}
