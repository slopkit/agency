/**
 * The retry rule for a nightly report's GitLab reads.
 *
 * A read that times out or answers `429`, `502`, `503` or `504` is attempted up
 * to three times, waiting about two seconds and then about eight, each wait
 * jittered by up to a second. Only reads opt in: `gitlabFetch` applies a policy
 * to `GET` requests only, so a report's issue edit, comment or re-drive POST is
 * never attempted twice, and the relay, the console and the agent tools pass no
 * policy at all.
 *
 * One policy object is shared by all the reads of one report run. Once a read
 * exhausts its attempts on a transient answer the policy is marked exhausted,
 * and the run's remaining reads make one attempt: a mid-run outage costs one
 * retried read instead of one per project.
 */
import { errorMessage } from "../errors.ts";
import { sleep as defaultSleep } from "../util/timeout.ts";

/** Total attempts for one read, including the first. */
export const REPORT_READ_ATTEMPTS = 3;
/** Wait before the second attempt, then before the third. */
export const REPORT_READ_DELAYS_MS: readonly number[] = [2_000, 8_000];
/** Upper bound of the jitter added to each wait. */
export const REPORT_READ_JITTER_MS = 1_000;
/** The statuses a report read retries; everything else answers once. */
export const REPORT_READ_TRANSIENT_STATUSES: readonly number[] = [
  429,
  502,
  503,
  504,
];

export type ReportReadRetryOptions = {
  /** Where the retry trace line goes; `console.log` when absent. */
  log?: (line: string) => void;
  /** Injectable wait, so tests time the backoff without sleeping. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable random source in `[0, 1]` for the jitter. */
  random?: () => number;
  attempts?: number;
  delaysMs?: readonly number[];
  jitterMs?: number;
};

export type ReportReadRetry = {
  readonly attempts: number;
  readonly delaysMs: readonly number[];
  readonly jitterMs: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly log: (line: string) => void;
  /**
   * Set once a read exhausts its attempts on a transient answer; every later
   * read in the same report run then makes one attempt.
   */
  exhausted: boolean;
};

export function createReportReadRetry(
  opts: ReportReadRetryOptions = {},
): ReportReadRetry {
  return {
    attempts: opts.attempts ?? REPORT_READ_ATTEMPTS,
    delaysMs: opts.delaysMs ?? REPORT_READ_DELAYS_MS,
    jitterMs: opts.jitterMs ?? REPORT_READ_JITTER_MS,
    sleep: opts.sleep ?? defaultSleep,
    random: opts.random ?? Math.random,
    log: opts.log ?? ((line) => console.log(line)),
    exhausted: false,
  };
}

/** True for the statuses a nightly report read retries. */
export function isReportRetryableStatus(status: number): boolean {
  return REPORT_READ_TRANSIENT_STATUSES.includes(status);
}

/**
 * True for a request the shared budget cut off. `AbortSignal.timeout` rejects
 * with a `TimeoutError`; a caller-aborted signal rejects with `AbortError`.
 */
export function isReportTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

/** The wait before the attempt after `attempt`, with its jitter. */
export function reportReadWaitMs(
  retry: ReportReadRetry,
  attempt: number,
): number {
  const base = retry.delaysMs[attempt - 1] ?? retry.delaysMs.at(-1) ?? 0;
  return base + Math.round(retry.random() * retry.jitterMs);
}

/** The one trace line a scheduled retry prints. */
export function reportReadRetryLine(input: {
  call: string;
  attempt: number;
  attempts: number;
  failure: string;
  waitMs: number;
}): string {
  return `gitlab read retry: ${input.call} attempt ${input.attempt}/${input.attempts}` +
    ` failed with ${input.failure}; waiting ${input.waitMs}ms`;
}

/** Remove a credential from text that is about to be logged or thrown. */
export function scrubToken(text: string, token: string): string {
  if (!token) return text;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Only a standalone token, so a one-character fixture token cannot rewrite
  // every word of an error message.
  return text.replace(
    new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "g"),
    "[redacted]",
  );
}

/** One failure's text for a trace line, never carrying the credential. */
export function reportFailureText(error: unknown, token = ""): string {
  return scrubToken(errorMessage(error), token);
}
