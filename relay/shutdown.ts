/**
 * Stopping the relay without dropping the wakes it already acked.
 *
 * A deploy sends SIGTERM and, after the pod's grace period, SIGKILL. The
 * relay used to keep none of that time for its own work: node runs as the
 * container's first process, the handler only ended the waits of wakes parked
 * on an absent runtime, and a dispatch halfway through preflight, clone or
 * trigger died with the pod. Now a stopping relay answers new hooks `503`
 * (GitLab delivers them again, to the new pod), waits for the dispatches it
 * already took up to `DRAIN_BOUND_MS`, then ends the remaining runtime waits
 * so their failure notes post, and exits. What still dies (a SIGKILL, a
 * crash) is in `relay_dispatch_intent`, and the next relay resends it
 * (`RECOVERY_DELAY_MS`).
 */
import { abandonWaitingWakes } from "./runtime-wait.ts";

/**
 * How long a stopping relay waits for its dispatches. A wake waiting out a
 * runtime rollout tries again for up to 6:40 (`runtime-wait.ts`), so this
 * covers most of one; the rest ends with a failure note.
 */
export const DRAIN_BOUND_MS = 300_000;

/** Time for the failure notes of the waits ended at the bound. */
export const NOTE_BOUND_MS = 15_000;

/**
 * When a starting relay looks for wakes a previous one did not finish. During
 * a rolling update the old pod drains beside the new one for up to its grace
 * period (330 s, deploy.nix), so looking any earlier would resend a wake the
 * old pod is still sending.
 */
export const RECOVERY_DELAY_MS = 360_000;

/** Rows younger than this at recovery time are left alone. */
export const RECOVERY_MIN_AGE_MS = 60_000;

/** A wake older than a day is the nightly report's, not a restart's. */
export const RECOVERY_MAX_AGE_MS = 24 * 3_600_000;

let draining = false;
const inflight = new Set<Promise<unknown>>();

/** Whether the relay is stopping: new hooks answer 503. */
export function isDraining(): boolean {
  return draining;
}

/** Count `work` as in flight until it settles; returns it unchanged. */
export function trackInflight<T>(work: Promise<T>): Promise<T> {
  inflight.add(work);
  const done = () => inflight.delete(work);
  work.then(done, done);
  return work;
}

/** How many dispatches are in flight. */
export function inflightCount(): number {
  return inflight.size;
}

/** Resolves true once nothing is in flight, false after `ms`. */
async function settled(ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (inflight.size > 0) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(inflight),
      new Promise((resolve) => {
        timer = setTimeout(resolve, left);
      }),
    ]);
    clearTimeout(timer);
  }
  return true;
}

/** Test helper: the relay is running again. */
export function resetDrain(): void {
  draining = false;
  inflight.clear();
}

/**
 * Drain and exit: refuse new hooks, wait for in-flight work up to
 * `boundMs`, end the runtime waits still open, give their notes `noteMs`,
 * then call `exit`.
 */
export async function shutdownRelay(opts: {
  exit: (code: number) => void;
  boundMs?: number;
  noteMs?: number;
  log?: (line: string) => void;
}): Promise<void> {
  const log = opts.log ?? ((line: string) => console.log(line));
  draining = true;
  const count = inflight.size;
  if (count) log(`relay: stopping, waiting for ${count} dispatch(es)`);
  if (!(await settled(opts.boundMs ?? DRAIN_BOUND_MS))) {
    const wakes = abandonWaitingWakes();
    log(
      `relay: drain bound reached with ${inflight.size} dispatch(es) in flight` +
        (wakes ? `, ${wakes} wake(s) waiting for another try` : ""),
    );
    if (!(await settled(opts.noteMs ?? NOTE_BOUND_MS))) {
      log(`relay: exiting with ${inflight.size} dispatch(es) left for the next relay`);
    }
  }
  opts.exit(0);
}
