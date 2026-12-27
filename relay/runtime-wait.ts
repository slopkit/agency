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
  DISPATCH_ATTEMPTS,
  isRuntimeUnreachable,
  withDispatchRetry,
} from "../src/runtime/dispatch-retry.ts";

/** Ends the wait of a wake when the relay itself has to stop. */
class RelayStoppedError extends Error {
  constructor() {
    super("the relay restarted before it could try again");
    this.name = "RelayStoppedError";
  }
}

/**
 * `error`, or, when the relay stopped during a wait, the failure that wake was
 * waiting out together with the stop. The note has to name the real cause: the
 * wait may be on the forge, or follow an answer that hides a delivered wake.
 */
export function withStopCause(error: unknown, failure: unknown): unknown {
  if (!(error instanceof RelayStoppedError) || failure === undefined) return error;
  return new Error(`${errorMessage(failure)}; ${error.message}`, { cause: failure });
}

/** Wakes sleeping between two tries, each with the way to end its wait. */
const waiting = new Set<() => void>();

/** Set once the relay is told to stop: a wait that would start now ends at once. */
let stopping = false;

/** Sleep between two tries of a wake; rejects as soon as the relay stops. */
export function wakeSleep(ms: number): Promise<void> {
  if (stopping) return Promise.reject(new RelayStoppedError());
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      waiting.delete(stop);
      reject(new RelayStoppedError());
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

/** How often one wake was sent so far; every wait for that wake shares it. */
export type WakeTries = { count: number };

/**
 * Run `call`, again and again while the runtime is unreachable.
 *
 * `tries` carries one budget across several calls for the same wake, so an
 * outage that is interrupted by other errors does not start the waits anew.
 */
export async function waitForRuntime<T>(
  label: string,
  call: () => Promise<T>,
  opts: {
    log: (line: string) => void;
    sleep?: (ms: number) => Promise<void>;
    tries?: WakeTries;
  },
): Promise<T> {
  const tries = opts.tries ?? { count: 0 };
  let failure: unknown;
  try {
    return await withDispatchRetry(
      label,
      async () => {
        tries.count++;
        try {
          return await call();
        } catch (error) {
          failure = error;
          throw error;
        }
      },
      {
        attempts: Math.max(1, DISPATCH_ATTEMPTS - tries.count),
        log: opts.log,
        retryable: isRuntimeUnreachable,
        sleep: opts.sleep ?? wakeSleep,
      },
    );
  } catch (error) {
    if (tries.count < 2 || !isRuntimeUnreachable(error)) {
      throw withStopCause(error, failure);
    }
    throw new Error(
      `${errorMessage(error)} (runtime unreachable, tried ${tries.count} times)`,
      { cause: error },
    );
  }
}
