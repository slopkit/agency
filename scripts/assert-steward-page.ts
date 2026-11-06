#!/usr/bin/env node
/**
 * Fail the pipeline when today's steward page is not in kit-memory.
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
 * `--wait-s` and print one line per attempt. Exit codes: 0 page present,
 * 1 missing when the budget ran out, 2 the guard itself was misconfigured.
 */

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const MEMORY_PROJECT = "slopkit/kit-memory";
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

function utcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function positive(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseArgs(
  argv: string[],
  now: Date,
): Options | { error: string } {
  let date = utcDate(now);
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

export function pagePath(date: string): string {
  return `roles/steward/daily/${date}.md`;
}

export function pageUrl(host: string, path: string): string {
  return `https://${host}/api/v4/projects/${
    encodeURIComponent(MEMORY_PROJECT)
  }/repository/files/${path.replaceAll("/", "%2F")}/raw?ref=main`;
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
  const host = env.GITLAB_HOST || "gitlab.techtailors.net";
  const token = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const path = pagePath(options.date);
  const url = pageUrl(host, path);
  // Attempts are `ceil(waitS / attemptS)`, and the wait after the last attempt
  // is skipped: sleeping past the budget cannot learn anything.
  const attempts = Math.max(1, Math.ceil(options.waitS / options.attemptS));
  // After parseArgs, so the default date's `now()` cannot skew the reading.
  const started = now().getTime();
  // Whole seconds, rounded: a sub-second answer is "0s", and the reader is
  // comparing minutes, not milliseconds.
  const elapsedS = () => Math.round((now().getTime() - started) / 1000);

  let code = "000";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchImpl(url, {
        headers: { "PRIVATE-TOKEN": token },
        signal: AbortSignal.timeout(30_000),
      });
      code = String(res.status);
      await res.body?.cancel();
    } catch (e) {
      // A network error is not a 404: keep the reason visible in the last line.
      code = e instanceof Error ? e.message : String(e);
    }
    log(`attempt ${attempt} ${code} ${path}`);
    if (/^2\d\d$/.test(code)) {
      log(`steward page present: ${path} after ${attempt} attempt(s) (${elapsedS()}s)`);
      return 0;
    }
    if (attempt < attempts) await sleep(options.attemptS * 1000);
  }
  logError(
    `ERROR: MISSING ${path} (${MEMORY_PROJECT} answered ${code}) after ${attempts} attempt(s) (${elapsedS()}s)`,
  );
  return 1;
}

if (import.meta.main) {
  process.exitCode = await run({
    args: process.argv.slice(2),
    env: process.env,
    fetchImpl: fetch,
  });
}
