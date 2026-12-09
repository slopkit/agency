#!/usr/bin/env node
/**
 * Fail the pipeline when today's steward page is not in the group's memory wiki.
 *
 *   node --experimental-strip-types scripts/assert-steward-page.ts \
 *     [--date YYYY-MM-DD] [--wait-s 1800] [--attempt-s 15]
 *
 * `steward-review` dispatches a Rig session and exits; the session writes
 * `roles/steward/daily/<date>.md` while it runs. A guard in the job's
 * `after_script` cannot fail the job (GitLab pins `after_script` to
 * allow_failure), so this is a job of its own: the session ran and left no
 * page is a red pipeline with a name, not a warning above "Job succeeded".
 *
 * The page lands seconds-to-minutes after dispatch, so poll for up to
 * `--wait-s` and print one line per attempt. Each answer is classified once and
 * the class decides both whether to retry and what closes the run:
 *
 * - present (`2xx`)
 * - not yet (`404`) — retried; an exhausted run keeps today's
 *   `ERROR: MISSING …` sentence, because the session may still be writing
 * - cannot read (`401`, `403`, and the other permanent `4xx`) — the first answer
 *   ends the run, because asking again cannot change an answer about the
 *   credential or the request
 * - could not read now (`5xx`, `408`, `429`, a thrown fetch error) — retried; an
 *   exhausted run says `COULD NOT READ …`, never `MISSING`
 *
 * Exit codes: 0 page present, 1 missing or unreadable, 2 the guard itself was
 * misconfigured.
 */

import { errorMessage } from "../src/errors.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { gitlabFetch } from "../src/gitlab/http.ts";
import {
  DEFAULT_MEMORY_GROUP,
  memoryGroupFromEnv,
  memoryProjectFromEnv,
} from "../src/memory/backend.ts";
import { utcDay } from "../src/util/day.ts";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const DEFAULT_MEMORY_PROJECT = "slopkit/kit-memory";

/**
 * The wiki the steward's sessions write today's page to: `kit-memory`, or
 * `kit-memory-flat-wiki` once the group is on the memory layer. The job runs
 * in a project's pipeline, which sees the group-level `KIT_MEMORY_LAYER_GROUPS`
 * on `slopkit`, as the relay that creates the steward's session does.
 */
export function stewardMemoryProject(
  env: Record<string, string | undefined>,
): string {
  return `${memoryGroupFromEnv(env) || DEFAULT_MEMORY_GROUP}/${memoryProjectFromEnv(env)}`;
}
const DEFAULT_WAIT_S = 1800;
const DEFAULT_ATTEMPT_S = 15;

export const USAGE =
  "usage: assert-steward-page.ts [--date YYYY-MM-DD] [--wait-s S] [--attempt-s S]";

export type Options = {
  date: string;
  waitS: number;
  attemptS: number;
};

export type RunOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  sleep?: (ms: number) => Promise<void>;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
  now?: () => Date;
};

function positive(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseArgs(
  argv: string[],
  now: Date,
): Options | { error: string } {
  let date = utcDay(now);
  let waitS = DEFAULT_WAIT_S;
  let attemptS = DEFAULT_ATTEMPT_S;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];
    const value = (): string | undefined => inline ?? argv[++i];
    if (flag === "--date") {
      const v = value();
      if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
        return { error: `--date needs YYYY-MM-DD, got ${JSON.stringify(v ?? "")}` };
      }
      date = v;
    } else if (flag === "--wait-s") {
      const n = positive(value());
      if (n === null) return { error: "--wait-s needs a positive number of seconds" };
      waitS = n;
    } else if (flag === "--attempt-s") {
      const n = positive(value());
      if (n === null) return { error: "--attempt-s needs a positive number of seconds" };
      attemptS = n;
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  return { date, waitS, attemptS };
}

/** One answer: a status the server gave, or the error the read threw. */
export type Answer = { status: number } | { error: string };

/** What the loop may do with one answer. The loop asks this, not the status. */
export type Verdict = "present" | "not-yet" | "cannot-read" | "could-not-read";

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
 * The line that ends a cannot-read run. `401`/`403` is the failure a human most
 * needs named: a revoked token, a lost `api` scope, or a removed membership,
 * all of which this guard used to report as a missing page after half an hour.
 */
export function cannotReadLine(
  path: string,
  code: string,
  attempt: number,
  elapsedS: number,
  project = DEFAULT_MEMORY_PROJECT,
): string {
  const head =
    `ERROR: CANNOT READ ${path} (${project} answered ${code}) after ${attempt} attempt(s) (${elapsedS}s)`;
  if (code === "401" || code === "403") {
    // The `steward-page` job sets GITLAB_TOKEN from GITLAB_GROUP_ACCESS_TOKEN, so
    // "check the token" on its own names a variable the job never sets. Say
    // both, and say where the read has to be allowed.
    return `${head} — check GITLAB_TOKEN / GITLAB_GROUP_ACCESS_TOKEN (the steward-page job sets GITLAB_TOKEN from GITLAB_GROUP_ACCESS_TOKEN), its api scope, and the identity's membership of ${project}`;
  }
  return `${head} — a retry cannot change this answer`;
}

export function pagePath(date: string): string {
  return `roles/steward/daily/${date}.md`;
}

/**
 * The page's raw path under the API root. `pageUrl` keeps the whole URL for the
 * reader; the request itself takes the path, so the shape owns the base, the
 * header and the timeout.
 */
function pagePathOnApi(
  path: string,
  project = DEFAULT_MEMORY_PROJECT,
): string {
  return `/projects/${
    encodeURIComponent(project)
  }/repository/files/${path.replaceAll("/", "%2F")}/raw?ref=main`;
}

/**
 * The page's raw URL. `api` is the base the shared endpoint rule resolved
 * (already ending in `/api/v4`), so this file never appends that segment or
 * names a host of its own.
 */
export function pageUrl(
  api: string,
  path: string,
  project = DEFAULT_MEMORY_PROJECT,
): string {
  return `${api}${pagePathOnApi(path, project)}`;
}

export async function run({
  args,
  env,
  fetchImpl,
  sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
  log = console.log,
  logError = console.error,
  now = () => new Date(),
}: RunOptions): Promise<number> {
  const options = parseArgs(args, now());
  if ("error" in options) {
    logError(`assert-steward-page: ${options.error}`);
    logError(USAGE);
    return 2;
  }
  // A CI job, so the endpoint is the pipeline's: `CI_API_V4_URL` outranks
  // `GITLAB_HOST`, which is only the fallback.
  const api = gitlabApiUrl(env, "pipeline");
  // The probe reads the status and cancels the body, so it takes the raw level
  // of the shape; the credential comes from the shared rule.
  const token = gitlabToken(env);
  const path = pagePath(options.date);
  const project = stewardMemoryProject(env);
  const apiPath = pagePathOnApi(path, project);
  // Attempts are `ceil(waitS / attemptS)`, and the wait after the last attempt
  // is skipped: sleeping past the budget cannot learn anything.
  const attempts = Math.max(1, Math.ceil(options.waitS / options.attemptS));
  // After parseArgs, so the default date's `now()` cannot skew the reading.
  const started = now().getTime();
  // Whole seconds, rounded: a sub-second answer is "0s", and the reader is
  // comparing minutes, not milliseconds.
  const elapsedS = () => Math.round((now().getTime() - started) / 1000);

  let code = "000";
  // Both are initialised for the compiler; the loop runs at least once.
  let answer: Answer = { error: "no attempt" };
  let verdict: Verdict = "could-not-read";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await gitlabFetch({
        apiUrl: api,
        token,
        path: apiPath,
        fetchFn: fetchImpl,
      });
      code = String(res.status);
      await res.body?.cancel();
      answer = { status: res.status };
    } catch (e) {
      // A network error is not a 404: keep the reason visible in the last line.
      code = errorMessage(e);
      answer = { error: code };
    }
    // The attempt line is printed before the class decides anything.
    log(`attempt ${attempt} ${code} ${path}`);
    verdict = classifyAnswer(answer);
    if (verdict === "present") {
      log(`steward page present: ${path} after ${attempt} attempt(s) (${elapsedS()}s)`);
      return 0;
    }
    if (verdict === "cannot-read") {
      // One attempt, no sleep: the answer cannot change between attempts.
      logError(cannotReadLine(path, code, attempt, elapsedS(), project));
      return 1;
    }
    // No sleep after the last attempt: the budget is already spent.
    if (attempt < attempts) await sleep(options.attemptS * 1000);
  }
  if (verdict === "not-yet") {
    logError(
      `ERROR: MISSING ${path} (${project} answered ${code}) after ${attempts} attempt(s) (${elapsedS()}s)`,
    );
  } else {
    logError(
      `ERROR: COULD NOT READ ${path} (${code}) after ${attempts} attempt(s) (${elapsedS()}s)`,
    );
  }
  return 1;
}

if (import.meta.main) {
  process.exitCode = await run({
    args: process.argv.slice(2),
    env: process.env,
    fetchImpl: fetch,
  });
}
