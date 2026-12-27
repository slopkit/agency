/**
 * A scheduled read of the supervisor that answers badly, retried for as long as
 * a rollout takes.
 *
 * The nightly handoff died 40 seconds into a fourteen-minute outage: three
 * `503`s inside forty seconds, then `exit status 1` at 07:28 while the runtime
 * answered again at 07:29:33. A read is idempotent, so asking again for minutes
 * is the cheapest way to make a schedule do its work; a `401` is not, and is
 * rethrown at once.
 *
 * The waits are jittered because the three daily lanes wake on the same clock
 * against the same runtime: without jitter their retries land in lockstep, and
 * one rollout takes three jobs down together.
 *
 * Deliberately free of `RuntimeClient`: it takes a promise-returning function
 * and an `unknown` error, so the test needs no HTTP and the wrapper cannot
 * couple itself to the client's error class.
 */

import { errorMessage } from "../errors.ts";

/**
 * Answers that mean "the edge answered, badly" — the request may work again.
 * `520`–`524` are Cloudflare's own codes, which is what a bad night here looks
 * like; `401`/`403`/`404` are answers about the request, not the weather.
 */
const RETRYABLE = new Set([
  408,
  425,
  429,
  500,
  502,
  503,
  504,
  520,
  521,
  522,
  524,
]);

/**
 * The waits before each retry, as `[min, max]` in milliseconds: five retries,
 * six calls. Jitter is drawn uniformly inside the upper half of each step, so
 * the budget totals between 3:20 and 6:40 (average 5:00) — long enough to
 * bracket a rollout, which the evidence puts at a 94-second deploy plus a
 * 190-second wait.
 *
 * The call budget is derived from this series rather than declared beside it: a
 * series that grows while the count does not silently truncates the budget back
 * to whatever the old count allowed.
 */
export const DELAY_BOUNDS_MS: ReadonlyArray<readonly [number, number]> = [
  [5_000, 10_000],
  [15_000, 30_000],
  [30_000, 60_000],
  [60_000, 120_000],
  [90_000, 180_000],
];

/** Total wait the series spans, at its shortest and at its longest. */
export const DISPATCH_BUDGET_MS: Readonly<{ min: number; max: number }> = {
  min: DELAY_BOUNDS_MS.reduce((sum, [low]) => sum + low, 0),
  max: DELAY_BOUNDS_MS.reduce((sum, [, high]) => sum + high, 0),
};

/**
 * The HTTP status an error carries, or `null` when it carries none.
 *
 * `@slopkit/runtime-client` throws `RuntimeHttpError` with the code as a public
 * `status` property. The field is read rather than `instanceof`-checked so a
 * client version that renames the class keeps working; the message is the
 * fallback for a version that drops the field (`GET session x failed: 522 …`),
 * which would otherwise silently turn the retry off.
 */
export function dispatchErrorStatus(error: unknown): number | null {
  if (typeof error === "object" && error !== null) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) return status;
  }
  const message = errorMessage(error);
  const match = /\bfailed: (\d{3})\b/.exec(message);
  return match ? Number(match[1]) : null;
}

/** True when the supervisor or its edge answered with a status worth retrying. */
export function isRetryableDispatchError(error: unknown): boolean {
  const status = dispatchErrorStatus(error);
  return status !== null && RETRYABLE.has(status);
}

/**
 * Answers that say the request never reached a runtime that could take it: a
 * runtime draining for a restart (`503`), or an edge that found no origin to
 * connect to. `502`, `504`, `520` and `524` are left out: the origin may have
 * been reached and done the work before the answer was lost.
 */
const UNREACHABLE = new Set([503, 521, 522, 523]);

/** `fetch` failures from before a connection existed, so nothing was sent. */
const NEVER_CONNECTED = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/**
 * True when a request can be sent again without doing its work twice, because
 * the runtime was not there to take it. A `fetch` that found no server carries
 * no status, only the network code of its cause; a connection that broke later
 * is not on that list, because the runtime may have read the request.
 */
export function isRuntimeUnreachable(error: unknown): boolean {
  const status = dispatchErrorStatus(error);
  if (status !== null) return UNREACHABLE.has(status);
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" && NEVER_CONNECTED.has(cause.code);
}

export type DispatchRetryOpts = {
  /**
   * Total calls, not retries: `6` is one call plus five retries. Defaults to
   * the delay series plus one.
   */
  attempts?: number;
  /** Injected so a test does not wait ten seconds. */
  sleep?: (ms: number) => Promise<void>;
  /** Injected so a test can pin the jitter; production uses `Math.random`. */
  random?: () => number;
  log?: (line: string) => void;
  /** Which errors earn another call. Defaults to `isRetryableDispatchError`. */
  retryable?: (error: unknown) => boolean;
};

/** Calls one dispatch makes before it gives up: derived from the series. */
export const DISPATCH_ATTEMPTS = DELAY_BOUNDS_MS.length + 1;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The wait before retry `attempt`, jittered inside that step's upper half. */
export function dispatchDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const [low, high] = DELAY_BOUNDS_MS[attempt - 1];
  return Math.round(low + random() * (high - low));
}

/**
 * Run `run`, retrying a retryable supervisor answer.
 *
 * The log line is written *before* the sleep: a job that is killed during the
 * wait still leaves evidence of what it was waiting for. A non-retryable error
 * — a `401`, a `TypeError` from a dead socket — is rethrown on its first
 * attempt with no sleep.
 */
export async function withDispatchRetry<T>(
  label: string,
  run: () => Promise<T>,
  opts: DispatchRetryOpts = {},
): Promise<T> {
  const attempts = opts.attempts ?? DISPATCH_ATTEMPTS;
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  const log = opts.log ?? ((line: string) => console.log(line));
  const retryable = opts.retryable ?? isRetryableDispatchError;
  for (let attempt = 1;; attempt++) {
    try {
      return await run();
    } catch (error) {
      const status = dispatchErrorStatus(error);
      if (
        !retryable(error) || attempt >= attempts ||
        attempt > DELAY_BOUNDS_MS.length
      ) {
        throw error;
      }
      const delay = dispatchDelayMs(attempt, random);
      log(
        `${label}: attempt ${attempt}/${attempts} failed status=${status ?? "none"}; retrying in ${
          Math.round(delay / 1000)
        }s`,
      );
      await sleep(delay);
    }
  }
}
