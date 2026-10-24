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
 * True for GitLab 5xx/429 responses, Cloudflare origin 52x errors, and
 * connection-level failures. HTTP 4xx (other than 408/425/429) is permanent.
 */
export function isTransientGitLabError(error: unknown): boolean {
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
