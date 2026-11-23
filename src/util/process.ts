import { spawn } from "node:child_process";

export type ProcessResult = {
  code: number;
  stdout: string;
  stderr: string;
};

/**
 * Run a command and collect output. Rejects on spawn failure (for example a
 * missing binary) instead of emitting an unhandled `error` event.
 *
 * `timeoutMs` kills the child and resolves with code `124`, because a knowledge
 * page's check is written by a model and must not be able to hang a run.
 */
export function runProcess(
  command: string,
  args: string[],
  cwd: string,
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: opts.env ?? process.env,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, opts.timeoutMs)
      : undefined;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        resolve({
          code: 124,
          stdout,
          stderr: `${stderr}\ntimed out after ${opts.timeoutMs}ms`,
        });
        return;
      }
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
