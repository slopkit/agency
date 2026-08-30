import { spawn } from "node:child_process";

export type RunFlueOpts = {
  agentFile: string;
  conversationId: string;
  message: string;
  /** JSON string passed as `--data` (MR/role context). */
  data?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export type SpawnFlue = (
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv },
) => Promise<number>;

/** Default spawn: `npx flue run` with inherited stdio. */
export function defaultSpawnFlue(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: "inherit",
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/**
 * Invoke Flue for a role agent file.
 * Injectable `spawnFn` keeps unit tests off the real CLI.
 */
export async function runFlue(
  opts: RunFlueOpts,
  spawnFn: SpawnFlue = defaultSpawnFlue,
): Promise<number> {
  const args = [
    "flue",
    "run",
    opts.agentFile,
    "--id",
    opts.conversationId,
    "--message",
    opts.message,
  ];
  if (opts.data !== undefined) {
    args.push("--data", opts.data);
  }
  return spawnFn("npx", args, {
    cwd: opts.cwd,
    env: opts.env,
  });
}
