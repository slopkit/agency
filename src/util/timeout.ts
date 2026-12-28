/**
 * One bounded await: run a task, give up after `ms`, and never let the
 * abandoned promise become an unhandled rejection.
 *
 * The two relay callers (a session-index description write and a wake marker
 * cast) differ only in what they do with the sentinel, so the timer, the race
 * and the handler hygiene live here rather than in each of them.
 */

/** What a race answers when the task outlived its bound. */
export const TIMED_OUT = Symbol("timed-out");
export type TimedOut = typeof TIMED_OUT;

/** Wait `ms` milliseconds; the default sleeper behind every injected retry wait. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Await `task()`, or answer `TIMED_OUT` after `ms`.
 *
 * `task` is a thunk so a rejection cannot exist before the race attaches its
 * handlers. `Promise.race` keeps a handler on every input, so a task that
 * settles after the sentinel is answered raises nothing; the timer is cleared
 * on every path and never holds the process open.
 */
export async function raceTimeout<T>(
  task: () => Promise<T>,
  ms: number,
): Promise<T | TimedOut> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<TimedOut>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([task(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
