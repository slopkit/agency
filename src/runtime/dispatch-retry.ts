/**
 * A scheduled read of the supervisor that answers badly, retried.
 *
 * The nightly job's failure mode was a single `522` from the edge answered
 * inside a 76-second run: the job died before it created or prompted anything,
 * and the pipeline went red with no page to show for the night. A read is
 * idempotent, so asking again in ten seconds is the cheapest way to make the
 * schedule do its work; a `401` is not, and is rethrown at once.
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

/** The delay before each retry: two retries, forty seconds on top of the read. */
const DELAYS_MS = [10_000, 30_000];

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

export type DispatchRetryOpts = {
  /** Total calls, not retries: `3` is one call plus two retries. */
  attempts?: number;
  /** Injected so a test does not wait ten seconds. */
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  const attempts = opts.attempts ?? 3;
  const sleep = opts.sleep ?? defaultSleep;
  const log = opts.log ?? ((line: string) => console.log(line));
  for (let attempt = 1;; attempt++) {
    try {
      return await run();
    } catch (error) {
      const status = dispatchErrorStatus(error);
      if (
        !isRetryableDispatchError(error) || attempt >= attempts ||
        attempt > DELAYS_MS.length
      ) {
        throw error;
      }
      const delay = DELAYS_MS[attempt - 1];
      log(
        `${label}: attempt ${attempt}/${attempts} failed status=${status}; retrying in ${
          delay / 1000
        }s`,
      );
      await sleep(delay);
    }
  }
}
