import { spawn, type ChildProcess } from "node:child_process";

export type ProcessResult = {
  code: number;
  stdout: string;
  stderr: string;
};

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform !== "win32") {
    try {
      // `detached: true` makes the child its own process-group leader, so the
      // negative pid reaches the shell and every grandchild it spawned.
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Fall through to killing the direct child when the group is gone.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // The child is already gone.
  }
}

/**
 * Run a command and collect output. Rejects on spawn failure (for example a
 * missing binary) instead of emitting an unhandled `error` event.
 *
 * Stdin is ignored so a child that falls back to reading it sees EOF instead
 * of a pipe nobody writes or closes. `timeoutMs` kills the process group and
 * resolves with code `124` once the child exits, without waiting for a
 * grandchild that may still hold the output pipe. A knowledge page's check is
 * written by a model and must not be able to hang a run.
 */
export function runProcess(
  command: string,
  args: string[],
  cwd: string,
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const detached = process.platform !== "win32";
    const child = spawn(command, args, {
      cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: ProcessResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(error);
    };
    const timedOutResult = (): ProcessResult => ({
      code: 124,
      stdout,
      stderr: `${stderr}\ntimed out after ${opts.timeoutMs}ms`,
    });

    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
        // The direct child may have exited already while a grandchild still
        // holds the pipe; do not wait for `close` in that case.
        if (child.exitCode !== null || child.signalCode !== null) {
          finish(timedOutResult());
        }
      }, opts.timeoutMs);
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", fail);
    child.on("exit", () => {
      // After a timeout, do not wait for stdio `close`, which waits for every
      // grandchild that inherited the pipes.
      if (timedOut) finish(timedOutResult());
    });
    child.on("close", (code) => {
      if (timedOut) {
        finish(timedOutResult());
        return;
      }
      finish({ code: code ?? 1, stdout, stderr });
    });
  });
}
