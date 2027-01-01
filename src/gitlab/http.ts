/**
 * Shared GitLab REST request shape: auth headers, the named timeout, raw and
 * parsed requests, and the page walk.
 *
 * The levels exist because call sites need different amounts of the answer, and
 * a shape that only hands back a parsed body would push the rest back into
 * copies:
 *
 * - `gitlabRead` runs one attempt, reading the headers and whatever body the
 *   caller needs, so a timeout while the body is arriving is retried and named
 *   like one before the headers.
 * - `gitlabFetch` answers the raw `Response` — a page walk that must read
 *   `x-next-page`, a trace read bounded by `content-range`, a probe that reads
 *   the status only, an upload whose body is `FormData`, and a caller that
 *   tolerates a `409` body.
 * - `gitlabRequest` answers the parsed body, or throws the named failure.
 * - `gitlabPages` answers every page of one listing.
 *
 * All of them build the request through one attempt helper, so the credential
 * header, the timeout and the failure text are one edit. A nightly report opts
 * into `retry` on its reads; no other caller passes it, and a non-GET is never
 * retried even when it is present.
 */
import {
  isReportRetryableStatus,
  type ReportReadRetry,
  reportFailureText,
  reportReadRetryLine,
  reportReadWaitMs,
  scrubToken,
} from "./report-read.ts";
import { isAbortedRequest } from "./retry.ts";

/** The default budget for one request. A call may name its own. */
export const GITLAB_REQUEST_TIMEOUT_MS = 30_000;

/** What every level needs to reach the instance: where, as whom, with what. */
export type GitLabCall = {
  /** Instance base, already ending in `/api/v4`. */
  apiUrl: string;
  /** An already-resolved credential; this module does not rank variables. */
  token: string;
  /** How `token` is presented; see `gitlabHeaders`. */
  authScheme?: GitLabAuthScheme;
  /** Inject a fake or retrying fetch. */
  fetchFn?: typeof fetch;
  /** Abort after this many milliseconds; defaults to the named budget. */
  timeoutMs?: number;
  /**
   * Opt-in retry for a nightly report's reads. Absent means one attempt, and
   * a non-GET is never retried even when set.
   */
  retry?: ReportReadRetry;
};

/** A resolved endpoint, credential and injected fetch, as a report run holds them. */
export type GitLabApiCall = GitLabCall & { fetchFn: typeof fetch };

export type GitLabFetchOptions = GitLabCall & {
  /** Path under `apiUrl`, query included. */
  path: string;
  method?: string;
  /**
   * A plain object or array is sent as JSON with `Content-Type`. Anything else
   * — `FormData` for the avatar upload, a string, a `URLSearchParams` — is sent
   * as it is, so `fetch` sets its own boundary and this module never claims a
   * content type it did not write.
   */
  body?: unknown;
  /** Extra request headers beside the auth header, e.g. `Range`. */
  headers?: Record<string, string>;
  /**
   * Error prefix, e.g. `get MR !3`. Absent, the call is named `METHOD path`
   * in retry traces and failures.
   */
  error?: string;
};

export type GitLabRequestOptions = GitLabFetchOptions & {
  /** Return null instead of throwing for these statuses. */
  allowStatus?: readonly number[];
  /** "none" skips JSON parsing (void/empty responses). */
  parse?: "json" | "none";
  /** Error prefix, e.g. `get MR !3`. */
  error: string;
};

export type GitLabPagesOptions = GitLabCall & {
  /** Instance-absolute path with its query, without the page parameter. */
  path: string;
  /** The query parameter that carries the page number. Default `page`. */
  pageParam?: string;
  /**
   * Rows per page the caller asks GitLab for. A batch shorter than this is the
   * last one: GitLab only announces a next page when it filled this one.
   */
  pageSize: number;
  /** Return what was read instead of throwing for these statuses. */
  allowStatus?: readonly number[];
  /**
   * Stop after this many pages. Absent means walk to the end, which is what a
   * caller listing "every" something wants. A caller that reads one bounded
   * batch — a wake's four reads — passes `1`: the walk still appends the page
   * parameter and reads `x-per-page`, so a bound is the same walk stopped
   * rather than a second implementation of it. A walk the bound ended while
   * rows still waited returns `truncated`, so a caller that counts rows can
   * print a lower bound instead of a tally.
   */
  maxPages?: number;
  /**
   * Stop after the page whose rows satisfy this, keeping that page. For a
   * newest-first listing with no date filter (a hook's delivery history),
   * `(rows) => oldest(rows) < since` reads only as far back as the caller
   * cares. A walk it ended is not `truncated`: the caller asked for no more.
   */
  until?: (batch: readonly unknown[]) => boolean;
  /** Error prefix, e.g. `list open MRs`. */
  error: string;
};

/**
 * Two credential kinds, two headers.
 *
 * A personal or project access token goes in `PRIVATE-TOKEN`. An OAuth 2.0
 * access token — what the console holds for the signed-in person — is only
 * accepted as `Authorization: Bearer`; sending it as `PRIVATE-TOKEN` is a 401.
 */
export type GitLabAuthScheme = "private-token" | "bearer";

export function gitlabHeaders(
  token: string,
  json = false,
  scheme: GitLabAuthScheme = "private-token",
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(scheme === "bearer"
      ? { Authorization: `Bearer ${token}` }
      : { "PRIVATE-TOKEN": token }),
  };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

/**
 * A failed call, carrying the status as a field as well as in the text.
 *
 * A caller that reports rather than throws reads `status` and keeps its own
 * line; a caller that only greps a red job reads `message`, which keeps the
 * verb and prefix of the call it came from. A status of 0 means there was no
 * HTTP answer to report: the walk could not use the cursor it was given.
 */
export class GitLabRequestError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = "GitLabRequestError";
    this.status = status;
  }
}

/**
 * True only for a plain object or an array — the JSON shapes this module writes.
 *
 * A `Buffer`, `Uint8Array`, `ReadableStream`, `Blob` or `URLSearchParams` is a
 * body in its own right: JSON-encoding one would send a different request than
 * the caller asked for, with a content type this module invented. This is the
 * function a future upload copies, so it says yes only to what it encodes.
 */
function isJsonBody(body: unknown): boolean {
  if (Array.isArray(body)) return true;
  return typeof body === "object" && body !== null &&
    Object.getPrototypeOf(body) === Object.prototype;
}

/**
 * Attempts made by one request, kept off the `Response` so no caller sees a
 * changed shape. `1` when the response was not retried.
 */
const RESPONSE_ATTEMPTS = new WeakMap<Response, number>();

/** How many attempts produced this response. */
export function responseAttempts(res: Response): number {
  return RESPONSE_ATTEMPTS.get(res) ?? 1;
}

/** The suffix a failure carries only when a read was retried. */
export function attemptsSuffix(attempts: number): string {
  return attempts > 1 ? ` (after ${attempts} attempts)` : "";
}

function recordAttempts(res: Response, attempts: number): Response {
  if (attempts > 1) RESPONSE_ATTEMPTS.set(res, attempts);
  return res;
}

/** One attempt, as `fetch` sees it. The auth header and budget are built here. */
async function fetchOnce(opts: GitLabFetchOptions): Promise<Response> {
  const fetchFn = opts.fetchFn ?? fetch;
  const json = isJsonBody(opts.body);
  return await fetchFn(`${opts.apiUrl}${opts.path}`, {
    method: opts.method ?? "GET",
    headers: {
      ...gitlabHeaders(
        opts.token,
        json,
        opts.authScheme ?? "private-token",
      ),
      ...opts.headers,
    },
    ...(opts.body === undefined
      ? {}
      : { body: json ? JSON.stringify(opts.body) : opts.body as RequestInit["body"] }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? GITLAB_REQUEST_TIMEOUT_MS),
  });
}

function statusFailure(res: Response): string {
  return `${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
}

async function scheduleRetry(
  retry: ReportReadRetry,
  call: string,
  attempt: number,
  failure: string,
): Promise<void> {
  const waitMs = reportReadWaitMs(retry, attempt);
  retry.log(
    reportReadRetryLine({
      call,
      attempt,
      attempts: retry.attempts,
      failure,
      waitMs,
    }),
  );
  await retry.sleep(waitMs);
}

/**
 * A timed-out attempt's next step: schedule another when the policy allows
 * one, otherwise mark the policy exhausted and throw the named failure.
 */
async function retryTimedOutAttempt(
  retry: ReportReadRetry,
  call: string,
  attempt: number,
  maxAttempts: number,
  failure: string,
): Promise<void> {
  if (!retry.exhausted && attempt < maxAttempts) {
    await scheduleRetry(retry, call, attempt, failure);
    return;
  }
  if (!retry.exhausted) retry.exhausted = true;
  throw new GitLabRequestError(
    `${call}: ${failure}${attemptsSuffix(attempt)}`,
    0,
  );
}

/** The failure one refused response answers with, carrying the call's prefix. */
async function failResponse(
  opts: { error: string; token: string },
  res: Response,
): Promise<never> {
  const body = scrubToken(await res.text(), opts.token);
  throw new GitLabRequestError(
    `${opts.error}: ${res.status} ${body}`.trim() +
      attemptsSuffix(responseAttempts(res)),
    res.status,
  );
}

/**
 * One attempt, as `fetch` sees it. The auth header and budget are built here.
 *
 * `consume` reads whatever part of the answer the caller needs — the body as
 * well as the response — so a timeout while the body is being read is the same
 * timed-out attempt as one before the headers, retried under a fresh request
 * budget and named with the call and attempts when it gives up.
 */
export async function gitlabRead<T>(
  opts: GitLabFetchOptions,
  consume: (res: Response, attempts: number) => Promise<T>,
): Promise<T> {
  const method = (opts.method ?? "GET").toUpperCase();
  const retry = method === "GET" ? opts.retry : undefined;
  if (!retry) {
    const res = await fetchOnce(opts);
    return await consume(res, 1);
  }
  const call = opts.error ?? `${method} ${opts.path}`;
  const maxAttempts = retry.exhausted ? 1 : retry.attempts;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    let res: Response;
    try {
      res = await fetchOnce(opts);
    } catch (error) {
      if (isAbortedRequest(error)) {
        await retryTimedOutAttempt(
          retry,
          call,
          attempt,
          maxAttempts,
          reportFailureText(error, opts.token),
        );
        continue;
      }
      throw new GitLabRequestError(
        `${call}: ${reportFailureText(error, opts.token)}`,
        0,
      );
    }
    const retryableStatus = !res.ok && isReportRetryableStatus(res.status);
    if (retryableStatus && !retry.exhausted && attempt < maxAttempts) {
      const failure = statusFailure(res);
      try {
        await res.body?.cancel();
      } catch {
        // The body of a retried answer is discarded either way.
      }
      await scheduleRetry(retry, call, attempt, failure);
      continue;
    }
    if (retryableStatus && !retry.exhausted) retry.exhausted = true;
    recordAttempts(res, attempt);
    try {
      return await consume(res, attempt);
    } catch (error) {
      // A read whose body timed out is a timed-out attempt too: the request
      // never answered the caller, so it gets the same retries and the same
      // call/attempts naming as one that timed out before the headers.
      if (isAbortedRequest(error)) {
        try {
          await res.body?.cancel();
        } catch {
          // The body is already failed; the next attempt starts clean.
        }
        await retryTimedOutAttempt(
          retry,
          call,
          attempt,
          maxAttempts,
          reportFailureText(error, opts.token),
        );
        continue;
      }
      throw error;
    }
  }
}

/** One request's headers, before its body is read. */
export async function gitlabFetch(
  opts: GitLabFetchOptions,
): Promise<Response> {
  return await gitlabRead(opts, (res) => Promise.resolve(res));
}

/** One request, with the body parsed and a failure that names the call. */
export async function gitlabRequest<T>(
  opts: GitLabRequestOptions,
): Promise<T | null> {
  return await gitlabRead(opts, async (res) => {
    if (opts.allowStatus?.includes(res.status)) return null;
    if (!res.ok) await failResponse(opts, res);
    if (opts.parse === "none" || res.status === 204) return null;
    return await res.json() as T;
  });
}

/**
 * Every page of one listing.
 *
 * The caller supplies the path and its query convention — the page parameter
 * and the page size — so a project listing, a group listing and a group member
 * list share one stop rule without this function learning about paths.
 *
 * The walk ends on an absent `x-next-page` or on a batch shorter than the page
 * GitLab actually served: `x-per-page` when the host sends it, the caller's
 * `pageSize` otherwise. Reading the served size matters because a host that
 * caps `per_page` below the request (`100` is the maximum on most instances)
 * would otherwise answer a full page that looks short, and the walk would end
 * there having dropped the rest without saying so. A cursor that is present but
 * unusable — not an integer, or below 1 — is not a page-out either: the walk
 * throws, because ending there would drop rows from a report without saying so.
 *
 * `allowStatus` ends the walk and returns what was read, for a listing whose
 * "no such path" is an ordinary empty answer (a tree read on a fresh branch).
 * `pages` counts the pages read, so a caller can say how much it looked at, and
 * `truncated` says the bound — not the listing — ended the walk: a caller that
 * counts rows decides from it whether its number is a tally or a lower bound.
 */
export async function gitlabPages<T>(
  opts: GitLabPagesOptions,
): Promise<{ items: T[]; pages: number; truncated: boolean }> {
  const items: T[] = [];
  let pages = 0;
  let page = 1;
  let truncated = false;
  const pageParam = opts.pageParam ?? "page";
  const joiner = opts.path.includes("?") ? "&" : "?";
  for (;;) {
    const outcome = await gitlabRead<
      | { kind: "allowed" }
      | { kind: "page"; res: Response; batch: T[] }
    >({
      apiUrl: opts.apiUrl,
      token: opts.token,
      authScheme: opts.authScheme,
      fetchFn: opts.fetchFn,
      timeoutMs: opts.timeoutMs,
      ...(opts.retry ? { retry: opts.retry } : {}),
      path: `${opts.path}${joiner}${pageParam}=${page}`,
      error: opts.error,
    }, async (res) => {
      if (opts.allowStatus?.includes(res.status)) return { kind: "allowed" };
      if (!res.ok) await failResponse(opts, res);
      const body = await res.json() as unknown;
      // A 200 with something other than a list is a read this walk cannot
      // use; throwing keeps the call's prefix instead of dying inside a
      // spread.
      if (!Array.isArray(body)) {
        throw new GitLabRequestError(
          `${opts.error}: expected a page of rows, got ${
            body === null ? "null" : typeof body
          }`,
          res.status,
        );
      }
      return { kind: "page", res, batch: body as T[] };
    });
    if (outcome.kind === "allowed") {
      return { items, pages, truncated };
    }
    const { res, batch } = outcome;
    pages++;
    items.push(...batch);
    const servedPerPage = Number(res.headers.get("x-per-page"));
    const pageSize = Number.isInteger(servedPerPage) && servedPerPage > 0
      ? servedPerPage
      : opts.pageSize;
    const next = res.headers.get("x-next-page");
    // A page that filled and announced a cursor has rows behind it; anything
    // else is the end of the listing. Computed before the bound so a bounded
    // walk can tell "this is all there was" from "there was more".
    const more = batch.length >= pageSize && Boolean(next);
    // The bound is checked before the next page is built: a full page that
    // announces a cursor still ends the walk here, so a caller that asked for
    // one page made one request.
    if (opts.maxPages != null && pages >= opts.maxPages) {
      truncated = more;
      break;
    }
    if (!more) break;
    if (opts.until?.(batch)) break;
    const nextPage = Number(next);
    if (!Number.isInteger(nextPage) || nextPage < 1) {
      // The request was fine; its cursor was not. Nothing HTTP-shaped to
      // report, so the status stays 0 rather than claiming the page's 200.
      throw new GitLabRequestError(
        `${opts.error}: x-next-page ${JSON.stringify(next)} is not a page`,
      );
    }
    page = nextPage;
  }
  return { items, pages, truncated };
}
