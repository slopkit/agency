/**
 * In-memory warm-env tracking for devenv sandboxes.
 *
 * Keep-alive: `devenv shell -- sleep infinity` in the sandbox cwd so a second
 * job for the same key sees "already up" and skips devenv yaml regen / cold wake.
 */
import { spawn, type ChildProcess } from "node:child_process";

export type KeepAliveHandle = {
  pid: number;
  child?: ChildProcess;
};

export type SpawnKeepAlive = (sandboxDir: string) => KeepAliveHandle;
export type KillKeepAlive = (handle: KeepAliveHandle) => void;

export type WarmEnvOptions = {
  /** Spawn a keep-alive process in the sandbox (default: devenv shell sleep). */
  spawnKeepAlive?: SpawnKeepAlive;
  /** Stop a keep-alive process (default: SIGTERM process group). */
  killKeepAlive?: KillKeepAlive;
  /** Resolve sandbox cwd from warm key when markUp is called without a path. */
  sandboxDirForKey?: (key: string) => string;
  /** Clock for idle tracking (tests). */
  now?: () => number;
};

export type WarmEnv = {
  isUp: (key: string) => boolean;
  /** Mark sandbox awake; spawn keep-alive when cold. */
  markUp: (key: string, sandboxDir?: string) => void;
  /** Idle sleep: stop keep-alive; keep PVC disk. */
  sleep: (key: string) => void;
  /** Clear all warm entries under an MR (e.g. after wipe). */
  clearMr: (projectId: string, mrIid: number) => void;
  /** Record last use time (for idle auto-sleep). */
  touch: (key: string) => void;
  /** Keys whose lastUsed is older than idleMs. */
  idleKeys: (idleMs: number) => string[];
};

export function sandboxWarmKey(
  projectId: string,
  mrIid: number,
  role: string,
): string {
  return `${projectId}/${mrIid}/${role}`;
}

/** Default: detached `devenv shell -- sleep infinity` in the sandbox. */
export function defaultSpawnKeepAlive(sandboxDir: string): KeepAliveHandle {
  const child = spawn("devenv", ["shell", "--", "sleep", "infinity"], {
    cwd: sandboxDir,
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
  if (child.pid == null) {
    throw new Error(`failed to spawn devenv keep-alive in ${sandboxDir}`);
  }
  return { pid: child.pid, child };
}

/** SIGTERM the process group when detached; fall back to the pid. */
export function defaultKillKeepAlive(handle: KeepAliveHandle): void {
  try {
    process.kill(-handle.pid, "SIGTERM");
  } catch {
    try {
      process.kill(handle.pid, "SIGTERM");
    } catch {
      // already dead
    }
  }
  handle.child?.removeAllListeners();
}

type Entry = {
  handle: KeepAliveHandle;
  lastUsed: number;
};

export function createWarmEnv(options: WarmEnvOptions = {}): WarmEnv {
  const spawnKeepAlive = options.spawnKeepAlive ?? defaultSpawnKeepAlive;
  const killKeepAlive = options.killKeepAlive ?? defaultKillKeepAlive;
  const sandboxDirForKey = options.sandboxDirForKey;
  const now = options.now ?? (() => Date.now());
  const up = new Map<string, Entry>();

  return {
    isUp(key) {
      return up.has(key);
    },
    markUp(key, sandboxDir) {
      if (up.has(key)) {
        const entry = up.get(key)!;
        entry.lastUsed = now();
        return;
      }
      const dir = sandboxDir ?? sandboxDirForKey?.(key);
      if (!dir) {
        throw new Error(
          `markUp(${key}): sandboxDir required (pass path or sandboxDirForKey)`,
        );
      }
      const handle = spawnKeepAlive(dir);
      up.set(key, { handle, lastUsed: now() });
    },
    sleep(key) {
      const entry = up.get(key);
      if (!entry) return;
      killKeepAlive(entry.handle);
      up.delete(key);
    },
    clearMr(projectId, mrIid) {
      const prefix = `${projectId}/${mrIid}/`;
      for (const key of [...up.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const entry = up.get(key);
        if (entry) killKeepAlive(entry.handle);
        up.delete(key);
      }
    },
    touch(key) {
      const entry = up.get(key);
      if (entry) entry.lastUsed = now();
    },
    idleKeys(idleMs) {
      const cutoff = now() - idleMs;
      const out: string[] = [];
      for (const [key, entry] of up) {
        if (entry.lastUsed < cutoff) out.push(key);
      }
      return out;
    },
  };
}

/**
 * Wake a sandbox if cold. Returns whether this call started a new warm session
 * (caller should ensure devenv.yaml when waking cold).
 */
export function wakeSandbox(
  warm: WarmEnv,
  key: string,
  sandboxDir?: string,
): "already-up" | "woke" {
  if (warm.isUp(key)) {
    warm.touch(key);
    return "already-up";
  }
  warm.markUp(key, sandboxDir);
  return "woke";
}

/** Idle sleep — stop keep-alive and clear warm map entry. */
export function sleepSandbox(warm: WarmEnv, key: string): void {
  warm.sleep(key);
}

/** Sleep every warm key idle longer than idleMs. Returns keys slept. */
export function sleepIdleSandboxes(warm: WarmEnv, idleMs: number): string[] {
  const keys = warm.idleKeys(idleMs);
  for (const key of keys) warm.sleep(key);
  return keys;
}
