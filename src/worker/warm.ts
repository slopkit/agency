/**
 * In-memory warm-env tracking for devenv sandboxes.
 *
 * Full `devenv up` process supervision still TODO (needs Nix-capable worker).
 * This map is the acceptance surface: a second job for the same key sees
 * "already up" and skips devenv yaml regen / cold wake.
 */

export type WarmEnv = {
  isUp: (key: string) => boolean;
  /** Mark sandbox awake. TODO: spawn/supervise real `devenv up`. */
  markUp: (key: string) => void;
  /** Idle sleep: drop warm state; keep PVC disk. TODO: stop devenv process. */
  sleep: (key: string) => void;
  /** Clear all warm entries under an MR (e.g. after wipe). */
  clearMr: (projectId: string, mrIid: number) => void;
};

export function sandboxWarmKey(
  projectId: string,
  mrIid: number,
  role: string,
): string {
  return `${projectId}/${mrIid}/${role}`;
}

export function createWarmEnv(): WarmEnv {
  const up = new Set<string>();
  return {
    isUp(key) {
      return up.has(key);
    },
    markUp(key) {
      // TODO(deploy): start `devenv up` (or persistent shell) and track pid.
      up.add(key);
    },
    sleep(key) {
      // TODO(deploy): SIGTERM the supervised devenv process; leave PVC intact.
      up.delete(key);
    },
    clearMr(projectId, mrIid) {
      const prefix = `${projectId}/${mrIid}/`;
      for (const key of [...up]) {
        if (key.startsWith(prefix)) up.delete(key);
      }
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
): "already-up" | "woke" {
  if (warm.isUp(key)) return "already-up";
  warm.markUp(key);
  return "woke";
}

/** Stub idle sleep — clears warm map entry. */
export function sleepSandbox(warm: WarmEnv, key: string): void {
  warm.sleep(key);
}
