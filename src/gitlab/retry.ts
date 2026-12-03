import { errorMessage } from "../errors.ts";
/**
 * Retry helpers for GitLab HTTP calls and network blips.
 * Keep this module free of I/O so unit tests stay local.
 */

const TRANSIENT_STATUS = new Set([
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
  523,
  524,
]);

const TRANSIENT_NETWORK =
  /fetch failed|socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR/i;

const STATUS_IN_MESSAGE =
  /\b(?:408|425|429|50[0-4]|52[0-4])\b/;

export function isTransientHttpStatus(status: number): boolean {
  return TRANSIENT_STATUS.has(status);
}

/**
 * A request the shared budget cut off. `AbortSignal.timeout` rejects with a
 * `TimeoutError` that carries no status and no network word, so a matcher that
 * only reads the text loses the one kind of stall a retry exists for.
 */
function isAbortedRequest(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

/**
 * True for GitLab 5xx/429 responses, Cloudflare origin 52x errors, connection
 * failures, and a request the shared budget aborted.
 *
 * A failure that carries a status is classified by it, so a read that reports
 * `503` as a field is transient even if the text around it changed; the text is
 * the fallback for errors that only mention a status. HTTP 4xx (other than
 * 408/425/429) is permanent.
 */
export function isTransientGitLabError(error: unknown): boolean {
  if (isAbortedRequest(error)) return true;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status > 0) {
    return isTransientHttpStatus(status);
  }
  const message = errorMessage(error);
  if (!message) return false;
  if (STATUS_IN_MESSAGE.test(message)) return true;
  return TRANSIENT_NETWORK.test(message);
}

export function retryDelayMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
): number {
  const exponential = baseDelayMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(maxDelayMs, exponential);
}

export type RetryOptions = {
  /** Total attempts, including the first one. */
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Stop retrying once this much wall time has passed. */
  maxElapsedMs?: number;
  shouldRetry?: (error: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 5);
  const baseDelayMs = options.baseDelayMs ?? 1_000;
  const maxDelayMs = options.maxDelayMs ?? 8_000;
  const shouldRetry = options.shouldRetry ?? isTransientGitLabError;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const start = now();
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !shouldRetry(error)) throw error;
      if (options.maxElapsedMs != null && now() - start >= options.maxElapsedMs) {
        throw error;
      }
      const delayMs = retryDelayMs(attempt, baseDelayMs, maxDelayMs);
      options.onRetry?.(error, attempt, delayMs);
      await sleep(delayMs);
    }
  }

  throw lastError;
}
