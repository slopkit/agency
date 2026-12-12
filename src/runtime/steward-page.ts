/**
 * Where the steward's daily page lives and what one read of it said.
 *
 * Two jobs ask this: `scripts/assert-steward-page.ts` — the guard that reds the
 * pipeline when the page never lands — and the steward dispatch job, which
 * follows the run it just started. Both need the same path, the same endpoint
 * rule, the same request and the same four classes, so all of it lives here
 * once and the callers keep only their own sentences and exit codes.
 *
 * Nothing in this module's chain may import a package, directly or not: the
 * guard's job runs with no `npm ci`, so its whole tree is relative modules and
 * Node built-ins. `readStewardPage` also cancels every response body it does not
 * read, because forty-eight polls that abandon bodies leak sockets.
 */
import { errorMessage } from "../errors.ts";
import { gitlabApiUrl, gitlabToken } from "../gitlab/env.ts";
import { gitlabFetch } from "../gitlab/http.ts";
import {
  DEFAULT_MEMORY_GROUP,
  memoryGroupFromEnv,
  memoryProjectFromEnv,
} from "../memory/backend.ts";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/**
 * The wiki project the steward's sessions write today's page to: `kit-memory`,
 * or `kit-memory-flat-wiki` once the group is on the memory layer. Both jobs
 * read the same env the relay used to create the session, so they agree.
 */
export function stewardMemoryProject(
  env: Record<string, string | undefined>,
): string {
  return `${memoryGroupFromEnv(env) || DEFAULT_MEMORY_GROUP}/${memoryProjectFromEnv(env)}`;
}

/** One answer: a status the server gave, or the error the read threw. */
export type Answer = { status: number } | { error: string };

/** What a caller may do with one answer. Callers ask this, not the status. */
export type Verdict = "present" | "not-yet" | "cannot-read" | "could-not-read";

/** One page read: the path it asked for, what came back, and its class. */
export type StewardPageRead = {
  /** Repo-relative path inside the memory project. */
  path: string;
  /** The status as text, or the message a thrown read carried. */
  code: string;
  verdict: Verdict;
};

/**
 * `4xx` answers a retry can still change: the server timed out waiting for the
 * request, or asked us to slow down. Both are the read not landing, not a
 * verdict about the page or the credential.
 */
const TRANSIENT_4XX = new Set([408, 429]);

export function classifyAnswer(answer: Answer): Verdict {
  if ("error" in answer) return "could-not-read";
  const { status } = answer;
  if (status >= 200 && status < 300) return "present";
  if (status === 404) return "not-yet";
  if (TRANSIENT_4XX.has(status)) return "could-not-read";
  if (status >= 400 && status < 500) return "cannot-read";
  // 5xx, and any status outside the ranges above: the read did not land, and
  // another attempt may change that.
  return "could-not-read";
}

/**
 * The class's word in a job log. `not-yet` is `missing`, the word the guard's
 * own sentence already uses, so a reader greps one vocabulary across both jobs.
 */
export const PAGE_WORD = {
  present: "present",
  "not-yet": "missing",
  "cannot-read": "cannot-read",
  "could-not-read": "could-not-read",
} as const satisfies Record<Verdict, string>;

/** A class as it reads in a job log. */
export type PageWord = (typeof PAGE_WORD)[Verdict];

export function pagePath(date: string): string {
  return `roles/steward/daily/${date}.md`;
}

/**
 * The page's raw path under the API root. `pageUrl` keeps the whole URL for the
 * reader; the request itself takes the path, so the shape owns the base, the
 * header and the timeout.
 */
function pagePathOnApi(path: string, project: string): string {
  return `/projects/${
    encodeURIComponent(project)
  }/repository/files/${path.replaceAll("/", "%2F")}/raw?ref=main`;
}

/**
 * The page's raw URL. `api` is the base the shared endpoint rule resolved
 * (already ending in `/api/v4`), so this file never appends that segment or
 * names a host of its own.
 */
export function pageUrl(api: string, path: string, project: string): string {
  return `${api}${pagePathOnApi(path, project)}`;
}

/**
 * One read of the page for `date`, classified.
 *
 * Never throws: a read that throws is `could-not-read` carrying the error text,
 * which is the difference between "no page" and "no answer" that both callers
 * act on.
 */
export async function readStewardPage(opts: {
  date: string;
  /** Instance base, already ending in `/api/v4`. */
  apiUrl: string;
  token: string;
  /** The wiki project, as `stewardMemoryProject` names it. */
  project: string;
  fetchFn?: FetchImpl;
}): Promise<StewardPageRead> {
  const path = pagePath(opts.date);
  try {
    const res = await gitlabFetch({
      apiUrl: opts.apiUrl,
      token: opts.token,
      path: pagePathOnApi(path, opts.project),
      fetchFn: opts.fetchFn,
    });
    const code = String(res.status);
    // The status is the whole answer; the body is not read, so cancel it.
    await res.body?.cancel();
    return { path, code, verdict: classifyAnswer({ status: res.status }) };
  } catch (e) {
    // A network error is not a 404: keep the reason visible in the caller's line.
    const code = errorMessage(e);
    return { path, code, verdict: classifyAnswer({ error: code }) };
  }
}

/**
 * The reader as a job wires it: the pipeline's endpoint and the job's own
 * credential, resolved once. A CI job, so `CI_API_V4_URL` outranks
 * `GITLAB_HOST`; the credential is `GITLAB_TOKEN` with the group token as the
 * fallback, the same ranking the guard has always used.
 */
export function stewardPageReader(
  env: NodeJS.ProcessEnv = process.env,
  fetchFn?: FetchImpl,
): (date: string) => Promise<StewardPageRead> {
  const apiUrl = gitlabApiUrl(env, "pipeline");
  const token = gitlabToken(env);
  const project = stewardMemoryProject(env);
  return (date) => readStewardPage({ date, apiUrl, token, project, fetchFn });
}
