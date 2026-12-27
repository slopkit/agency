/**
 * Holding a wake while the runtime is away.
 *
 * A runtime rollout answers `503` for one to two minutes, and a wake that meets
 * one used to be dropped after 25 seconds: the MR got a failure note and nobody
 * tried again until a person asked. This module sends such a wake again for as
 * long as the daily lanes wait out a rollout (`DELAY_BOUNDS_MS`, 3:20 to 6:40).
 *
 * Only an answer that means *the runtime never took this wake* is waited out
 * (`isRuntimeUnreachable`). An answer that may hide a delivered wake (`502`,
 * `504`, `520`, `524`) is the caller's to weigh, because sending it again can
 * run the role twice.
 */
import { errorMessage } from "../src/errors.ts";
import {
  isRuntimeUnreachable,
  withDispatchRetry,
} from "../src/runtime/dispatch-retry.ts";

/** What a waiting wake is told when the relay itself has to stop. */
const RELAY_STOPPED = "the relay restarted while waiting for the runtime";

/** Wakes sleeping between two tries, each with the way to end its wait. */
const waiting = new Set<() => void>();

/** Set once the relay is told to stop: a wait that would start now ends at once. */
let stopping = false;

/** Sleep between two tries of a wake; rejects as soon as the relay stops. */
export function wakeSleep(ms: number): Promise<void> {
  if (stopping) return Promise.reject(new Error(RELAY_STOPPED));
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      waiting.delete(stop);
      reject(new Error(RELAY_STOPPED));
    };
    const timer = setTimeout(() => {
      waiting.delete(stop);
      resolve();
    }, ms);
    waiting.add(stop);
  });
}

/** Test helper: the relay is running again. */
export function resetWakeWaits(): void {
  stopping = false;
}

/**
 * End every wait at once, refuse new ones, and say how many there were.
 *
 * The waits live in this process, so a relay that stops would take the wake and
 * its failure note with it. Ending the wait sends each one down its ordinary
 * failure path, which posts the note.
 */
export function abandonWaitingWakes(): number {
  stopping = true;
  const stops = [...waiting];
  for (const stop of stops) stop();
  return stops.length;
}

/** Run `call`, again and again while the runtime is unreachable. */
export async function waitForRuntime<T>(
  label: string,
  call: () => Promise<T>,
  opts: { log: (line: string) => void; sleep?: (ms: number) => Promise<void> },
): Promise<T> {
  let tries = 0;
  try {
    return await withDispatchRetry(
      label,
      () => {
        tries++;
        return call();
      },
      {
        log: opts.log,
        retryable: isRuntimeUnreachable,
        sleep: opts.sleep ?? wakeSleep,
      },
    );
  } catch (error) {
    if (tries < 2 || !isRuntimeUnreachable(error)) throw error;
    throw new Error(
      `${errorMessage(error)} (runtime unreachable, tried ${tries} times)`,
      { cause: error },
    );
  }
}
