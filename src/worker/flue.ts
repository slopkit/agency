import { access } from "node:fs/promises";
import { join } from "node:path";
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

export type PathExists = (path: string) => Promise<boolean>;

/** Default spawn with inherited stdio. */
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

async function defaultPathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function wantDevenv(env?: NodeJS.ProcessEnv): boolean {
  const raw = env?.KIT_USE_DEVENV ?? process.env.KIT_USE_DEVENV;
  if (raw === undefined || raw === "") return true;
  return raw !== "0" && raw.toLowerCase() !== "false";
}

/**
 * Resolve `@flue/cli` bin. Sandbox cwd has no flue package; bare `npx flue`
 * downloads the unrelated npm `flue` (Firebase sync daemon).
 */
export function resolveFlueBin(env?: NodeJS.ProcessEnv): string {
  const root =
    env?.KIT_AGENCY_ROOT || process.env.KIT_AGENCY_ROOT || "";
  if (root) return join(root, "node_modules", ".bin", "flue");
  return "flue";
}

/**
 * Invoke Flue for a role agent file.
 * Prefers `devenv shell -- <agency>/node_modules/.bin/flue run …` when
 * KIT_USE_DEVENV is on (default) and `devenv.yaml` exists in cwd.
 * Injectable `spawnFn` / `pathExists` keep unit tests off the real CLI.
 */
export async function runFlue(
  opts: RunFlueOpts,
  spawnFn: SpawnFlue = defaultSpawnFlue,
  pathExists: PathExists = defaultPathExists,
): Promise<number> {
  const flueBin = resolveFlueBin(opts.env);
  const flueArgs = [
    "run",
    opts.agentFile,
    "--id",
    opts.conversationId,
    "--message",
    opts.message,
  ];
  if (opts.data !== undefined) {
    flueArgs.push("--data", opts.data);
  }

  const cwd = opts.cwd;
  const env = opts.env;
  const devenvYaml = cwd ? join(cwd, "devenv.yaml") : "";
  const useDevenv = Boolean(
    cwd && wantDevenv(env) && (await pathExists(devenvYaml)),
  );

  if (useDevenv) {
    return spawnFn("devenv", ["shell", "--", flueBin, ...flueArgs], {
      cwd,
      env,
    });
  }

  return spawnFn(flueBin, flueArgs, {
    cwd,
    env,
  });
}
