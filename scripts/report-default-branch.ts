#!/usr/bin/env node
/**
 * One line a night about the default branch's head.
 *
 *   GITLAB_TOKEN=… CI_DEFAULT_BRANCH=main \
 *     node --experimental-strip-types scripts/report-default-branch.ts \
 *     [--project 102] [--environment production]
 *
 * `main` broke on `3bd7a624` and the pipeline whose head was green five minutes
 * later is the one a reader sees; nothing named the red one. This reads GitLab
 * rather than the pipeline that runs it, so it can name a red that no job in
 * tonight's run ever saw:
 *
 *   default-branch: sha=fcb952f4 head=17412 success | last-red=17411 test-node (9 x TS2451) 4h40m ago
 *
 * The same night produced a red that means nothing: `17375`'s `deploy` ended
 * `failed_outdated_deployment_job` without starting, because an older pipeline's
 * deployment had already succeeded. Production was right and the pipeline was
 * red. GitLab names that condition on the job itself, so the line says it
 * instead of counting errors in a trace that has none:
 *
 *   default-branch: sha=848cd838 head=17376 success | last-red=17375 deploy (superseded, production=262627dd) 0m ago
 *
 * The job is green whatever the line says. A report that reds every night is a
 * report nobody reads; it exits non-zero only when it could not read the default
 * branch at all, which is a broken check rather than a finding. It never
 * comments on a merge request, wakes nobody, and writes nothing but this line.
 *
 * Both pipeline facts are about pushes to the branch. The maintenance crons run
 * on `main` too — `steward-review`, `cleanup-projects`, this job — so the newest
 * pipeline on the branch is usually a schedule, and a scheduled job's red is a
 * maintenance finding rather than a broken tree: `17440` was red on a
 * `kit:janitor-review` killed by runtime 503s while `17437`, the newest push on
 * the same sha, was green. A schedule is never the head and a scheduled red is
 * never the last red.
 *
 * The error count is the only part that needs a job's trace, so it has a
 * budget: failed jobs only, a bounded read, and when the trace is expired, too
 * large, or holds no error summary the job is named with no count. The line is
 * never dropped for a missing count — this repo already has a 29-minute job
 * whose log limit is its own problem (`!208`), and a report must not inherit it.
 */
import type { FetchImpl } from "../src/util/fetch.ts";
import { errorMessage } from "../src/errors.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { judgeFailedRun } from "../src/forge/ci-failure.ts";
import {
  attemptsSuffix,
  gitlabPages,
  gitlabRead,
  responseAttempts,
  type GitLabApiCall,
} from "../src/gitlab/http.ts";
import { createReportReadRetry } from "../src/gitlab/report-read.ts";
import { flagValue } from "../src/util/cli-args.ts";
import {
  DEFAULT_HOST,
  fleetToken,
  readFleetInventory,
  registryRead,
  summarizeFleet,
} from "./fleet-inventory.ts";

/**
 * How much of one job's trace this reads. Nine typecheck errors are 18 KB and a
 * full `test-node` trace is a few hundred; two mebibytes is a hundred times the
 * largest useful one and still a bound a report can pay every night.
 */
export const MAX_TRACE_BYTES = 2 * 1024 * 1024;

/** GitLab's own name for "an older deployment already ran". */
const SUPERSEDED_DEPLOY = "failed_outdated_deployment_job";

/**
 * `ESC [ 38;2;225;80;80;1m` and friends: a trace carries colours, a count does
 * not. Built from the code point rather than written as `\u001b`, which the
 * linter reads as a stray control character in the source.
 */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** oxlint's summary line, the one count that is a total rather than a sample. */
const OXLINT_SUMMARY = /\bFound \d+ warnings? and (\d+) errors?\./g;
/** `typescript(TS2451)`, `error TS2451:` — the code a reader recognises. */
const TS_CODE = /\bTS\d{4}\b/g;
/**
 * GitLab prefixes every trace line with `<timestamp> <stream> `, so an
 * anchored match sees the prefix rather than the error. Stripping it is what
 * lets the same regex read a local run and a job log.
 */
const TRACE_PREFIX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z \d{2}[OE] ?/;
/**
 * One error when there is no summary to trust instead: a lint error, a tsc
 * error, an unhandled one (`RuntimeHttpError: … 503`), or a bare `ERROR:` line
 * a publish helper prints (`ERROR: ABSENT chromium@… the registry has no such
 * tag`). The runner's own closing line is not an error it found, so it is
 * excluded.
 */
const ERROR_LINE = /^\s*(?:×|error TS\d{4}:|\w*Error:|ERROR:)/;
const RUNNER_EPILOGUE = /^\s*ERROR: Job failed/;

type Pipeline = {
  id: number;
  sha: string;
  status: string;
  source?: string;
  updated_at?: string;
};

type Job = {
  id: number;
  name: string;
  status: string;
  stage?: string;
  failure_reason?: string | null;
  finished_at?: string | null;
};

/**
 * The only pipeline source that tests the branch. A UI merge lands as `push`
 * too (`17412`, `17437`); a manual run or a schedule does not.
 */
const CODE_SOURCE = "push";

/**
 * The newest pipeline a push produced, or none.
 *
 * `source` goes to GitLab so the page it returns is already the right kind, and
 * the filter repeats here: a server that ignored the parameter would otherwise
 * hand back the schedule this job runs inside, which is the exact answer this
 * guard exists to keep out.
 */
export function newestPush(pipelines: Pipeline[]): Pipeline | undefined {
  return pipelines.find((pipeline) => pipeline.source === CODE_SOURCE);
}

type Deployment = {
  id: number;
  sha: string;
  status: string;
  environment?: { name?: string } | null;
  deployable?: { id?: number } | null;
};

export type LastRed = {
  pipeline: number;
  job: string;
  /** Absent when the pipeline states no readable finish time. */
  age?: string;
  /** Absent when the trace said no count, or said nothing this can count. */
  count?: { errors: number; code?: string };
  /** Why there is no count, when there is none and the reader would ask. */
  unreadable?: string;
  /** The failed job was refused because production already moved on. */
  superseded?: { production?: string };
};

export type DefaultBranchLine = {
  sha: string;
  /** The newest push to the branch, or none. */
  head: { pipeline: number; status: string; sha: string } | null;
  lastRed: LastRed | null;
  /** The fleet inventory token, e.g. `fleet=11/11` or `fleet=MISSING:developer`. */
  fleet: string;
};

export type RunOptions = {
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  /**
   * The registry's fetch. Separate from `fetchImpl` on purpose: the GitLab
   * calls carry PRIVATE-TOKEN, and the registry HEAD must never carry it.
   */
  registryFetchImpl?: FetchImpl;
  args?: string[];
  /** Fixed in tests; the age of a red is otherwise read from the clock. */
  now?: Date;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
  /** Injectable wait and jitter for the read retry, for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

/** `16d1e8c0`, the way GitLab shortens a sha in a trace. */
export function shortSha(sha: string): string {
  return sha.slice(0, 8);
}

/**
 * How long ago, in the shape a person reads at a glance: `38s`, `12m`,
 * `4h40m`, `2d3h`. Coarse on purpose — the line answers "is this from last
 * night or from four days ago", not "when exactly".
 */
export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours}h` : `${hours}h${rest}m`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest === 0 ? `${days}d` : `${days}d${rest}h`;
}

/**
 * The count and the code from one job's trace, or null when it holds neither.
 *
 * The summary line is preferred over counting error lines because it is the
 * tool's own total, and it is the **last** summary that counts: `test-node`
 * ends with `check:types` and then `lint`, so a trace holds one summary per
 * command and the one that failed is the later. Reading the first answers
 * `check:types`'s `0 errors` on every lint failure.
 *
 * A summary that reports no errors is not a count, so it falls through to the
 * error lines rather than ending the search: a job that prints `0 errors` and
 * then dies on something else still has a failure worth counting. A failure
 * with neither (a test failure, an aborted install) is named without a count
 * rather than with a number assembled from log noise.
 */
export function countErrors(raw: string): { errors: number; code?: string } | null {
  const lines = raw.replace(ANSI, "").split("\n")
    .map((line) => line.replace(TRACE_PREFIX, ""));
  const trace = lines.join("\n");
  const codes = trace.match(TS_CODE) ?? [];
  const code = codes.length > 0 ? mostFrequent(codes) : undefined;

  const summary = [...trace.matchAll(OXLINT_SUMMARY)].at(-1);
  const stated = summary ? Number(summary[1]) : 0;
  if (stated > 0) return { errors: stated, ...(code ? { code } : {}) };

  const errors = lines.filter((line) =>
    ERROR_LINE.test(line) && !RUNNER_EPILOGUE.test(line)
  ).length;
  return errors > 0 ? { errors, ...(code ? { code } : {}) } : null;
}

function mostFrequent(values: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | undefined;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

export function renderLine(line: DefaultBranchLine): string {
  const head = line.head === null
    ? "head=none"
    : `head=${line.head.pipeline} ${line.head.status}` +
      (line.head.sha === line.sha ? "" : ` (at ${shortSha(line.head.sha)})`);
  const red = line.lastRed === null ? "last-red=none" : renderRed(line.lastRed);
  return `default-branch: sha=${shortSha(line.sha)} ${head} | ${red} | ${line.fleet}`;
}

function renderRed(red: LastRed): string {
  let detail: string;
  if (red.superseded) {
    detail = red.superseded.production
      ? ` (superseded, production=${shortSha(red.superseded.production)})`
      : " (superseded)";
  } else if (red.count) {
    detail = red.count.code
      ? ` (${red.count.errors} x ${red.count.code})`
      : ` (${red.count.errors} ${red.count.errors === 1 ? "error" : "errors"})`;
  } else if (red.unreadable) {
    detail = ` (no count: ${red.unreadable})`;
  } else {
    detail = "";
  }
  return `last-red=${red.pipeline} ${red.job}${detail}` +
    (red.age ? ` ${red.age} ago` : " age unknown");
}

/** Either the value, or what stopped the read. */
type Read<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; message: string };

function failure(res: Response, path: string): string {
  const base = `${res.status} ${res.statusText}`.trim();
  const attempts = responseAttempts(res);
  return attempts > 1
    ? `GET ${path}: ${base}${attemptsSuffix(attempts)}`
    : base;
}

async function getJson<T>(api: GitLabApiCall, path: string): Promise<Read<T>> {
  try {
    // The raw response level: this report keeps its own
    // `"<status> <statusText>"` line, and its callers report a failed read
    // rather than throwing it. The body is read inside the retried attempt.
    return await gitlabRead<Read<T>>({ ...api, path }, async (res) => {
      if (!res.ok) {
        return { ok: false, status: res.status, message: failure(res, path) };
      }
      return { ok: true, value: await res.json() as T };
    });
  } catch (error) {
    return { ok: false, status: 0, message: errorMessage(error) };
  }
}

type TraceRead = { ok: true; text: string } | { ok: false; reason: string };

/**
 * One job's trace, read within `MAX_TRACE_BYTES`.
 *
 * `Range` asks for the first `MAX_TRACE_BYTES` and a `206` that reports a
 * larger total is over budget before a byte is read. A `206` whose
 * `content-range` states no total is a partial view this cannot vouch for, so
 * it costs the count too — an undercount reads as a count. A server that
 * ignores `Range` gets the same answer from the stream: stop at the bound and
 * cancel, so a 29-minute deploy log cannot become tonight's read.
 */
async function readTrace(api: GitLabApiCall, path: string): Promise<TraceRead> {
  try {
    // `Range` is the caller's extra header; the auth header and the budget are
    // still the shape's. Reading the stream is inside the retried attempt, so
    // a timeout while the trace is arriving is retried like one before it.
    return await gitlabRead<TraceRead>({
      ...api,
      path,
      headers: { Range: `bytes=0-${MAX_TRACE_BYTES - 1}` },
    }, async (res) => {
      if (!res.ok) return { ok: false, reason: `trace ${failure(res, path)}` };

      const range = res.headers.get("content-range");
      const total = range ? Number(/\/(\d+)\s*$/.exec(range)?.[1] ?? NaN) : NaN;
      if (Number.isFinite(total) && total > MAX_TRACE_BYTES) {
        return {
          ok: false,
          reason: `trace larger than ${MAX_TRACE_BYTES} bytes`,
        };
      }
      if (res.status === 206 && !Number.isFinite(total)) {
        return { ok: false, reason: "trace is a partial read of unknown length" };
      }
      if (!res.body) {
        const text = await res.text();
        return text.length > MAX_TRACE_BYTES
          ? { ok: false, reason: `trace larger than ${MAX_TRACE_BYTES} bytes` }
          : { ok: true, text };
      }

      const chunks: Buffer[] = [];
      let read = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        read += value.byteLength;
        if (read > MAX_TRACE_BYTES) {
          await reader.cancel().catch(() => {});
          return {
            ok: false,
            reason: `trace larger than ${MAX_TRACE_BYTES} bytes`,
          };
        }
        chunks.push(Buffer.from(value));
      }
      return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
    });
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  }
}

/**
 * The deployments this reads, newest first, or null when they cannot be read.
 *
 * A failed production deploy and a superseded one both leave a failed
 * deployment beside an earlier success, so the deployments alone cannot tell
 * them apart — the job's `failure_reason` is what names the condition. What
 * they do answer is which sha production runs, which is the part a reader
 * needs.
 */
async function deployments(
  api: GitLabApiCall,
  project: string,
): Promise<Deployment[] | null> {
  const read = await getJson<Deployment[]>(
    api,
    `/projects/${encodeURIComponent(project)}` +
      "/deployments?per_page=100&order_by=id&sort=desc",
  );
  return read.ok ? read.value : null;
}

function productionSha(
  all: Deployment[] | null,
  jobId: number,
  environment: string,
): string | undefined {
  if (!all) return undefined;
  const own = all.find((deployment) => deployment.deployable?.id === jobId);
  const name = own?.environment?.name || environment;
  return all
    .filter((deployment) =>
      deployment.status === "success" &&
      (deployment.environment?.name ?? name) === name
    )
    .sort((a, b) => b.id - a.id)[0]?.sha;
}

/** How long ago the pipeline finished, or undefined when it does not say. */
function pipelineAge(pipeline: Pipeline, now: Date): string | undefined {
  const at = Date.parse(pipeline.updated_at ?? "");
  return Number.isFinite(at) ? formatAge(now.getTime() - at) : undefined;
}

/** The job in a failed pipeline that the line should name. */
function failingJob(jobs: Job[]): Job | undefined {
  return jobs.find((job) => job.status === "failed");
}

type JobsRead =
  | { ok: true; jobs: Job[] }
  | { ok: false; reason: string };

/**
 * Every job of one pipeline, each at its newest attempt, or why it could not
 * be read. A failed later page fails the whole read rather than looking like a
 * shorter job list.
 */
async function readPipelineJobs(
  api: GitLabApiCall,
  project: string,
  pipelineId: number,
): Promise<JobsRead> {
  try {
    const { items } = await gitlabPages<Job>({
      ...api,
      path: `/projects/${encodeURIComponent(project)}` +
        `/pipelines/${pipelineId}/jobs?per_page=100`,
      pageSize: 100,
      error: `list jobs of pipeline ${pipelineId}`,
    });
    return { ok: true, jobs: items };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  }
}

/**
 * The newest failed push pipeline whose jobs hold a failed job. A failed
 * pipeline with every job `success` or `skipped` (or no jobs) is a verdict
 * check on an otherwise green run and is skipped. An unreadable job list — or
 * one this cannot settle — stops the walk and keeps today's `unknown` line for
 * that pipeline.
 */
async function newestLastRed(
  api: GitLabApiCall,
  project: string,
  reds: Pipeline[],
  environment: string,
  now: Date,
  log: (...args: unknown[]) => void,
): Promise<LastRed | null> {
  for (const pipeline of reds) {
    const age = pipelineAge(pipeline, now);
    const jobsRead = await readPipelineJobs(api, project, pipeline.id);
    if (!jobsRead.ok) {
      log(`last-red: no job to name (${jobsRead.reason})`);
      return {
        pipeline: pipeline.id,
        job: "unknown",
        age,
        unreadable: jobsRead.reason,
      };
    }
    const judgement = judgeFailedRun(jobsRead.jobs);
    if (judgement === "not_ci_failed") continue;
    if (judgement === "unknown") {
      const reason = "no failed job in the pipeline";
      log(`last-red: no job to name (${reason})`);
      return { pipeline: pipeline.id, job: "unknown", age, unreadable: reason };
    }
    return await lastRed(
      api,
      project,
      pipeline,
      jobsRead.jobs,
      environment,
      now,
      log,
    );
  }
  return null;
}

async function lastRed(
  api: GitLabApiCall,
  project: string,
  pipeline: Pipeline,
  jobs: Job[],
  environment: string,
  now: Date,
  log: (...args: unknown[]) => void,
): Promise<LastRed> {
  const age = pipelineAge(pipeline, now);
  const job = failingJob(jobs);
  if (!job) {
    const reason = "no failed job in the pipeline";
    log(`last-red: no job to name (${reason})`);
    return { pipeline: pipeline.id, job: "unknown", age, unreadable: reason };
  }

  if (job.failure_reason === SUPERSEDED_DEPLOY) {
    const production = productionSha(
      await deployments(api, project),
      job.id,
      environment,
    );
    return {
      pipeline: pipeline.id,
      job: job.name,
      age,
      superseded: production ? { production } : {},
    };
  }

  const trace = await readTrace(
    api,
    `/projects/${encodeURIComponent(project)}/jobs/${job.id}/trace`,
  );
  if (!trace.ok) {
    log(`last-red: ${job.name} trace unreadable (${trace.reason})`);
    return { pipeline: pipeline.id, job: job.name, age, unreadable: trace.reason };
  }
  const count = countErrors(trace.text);
  if (!count) {
    log(`last-red: ${job.name} trace holds no error summary`);
    return {
      pipeline: pipeline.id,
      job: job.name,
      age,
      unreadable: "no error summary in the trace",
    };
  }
  return { pipeline: pipeline.id, job: job.name, age, count };
}

export async function main({
  env,
  fetchImpl,
  registryFetchImpl,
  args = [],
  now = new Date(),
  log = console.log,
  logError = console.error,
  sleep,
  random,
}: RunOptions): Promise<number> {
  // A CI job, so the endpoint is the pipeline's: `CI_API_V4_URL` outranks
  // `GITLAB_HOST`, which is only the fallback, and the credential is the shared
  // rule's.
  const project = env.GITLAB_PROJECT_ID || env.CI_PROJECT_ID ||
    env.GITLAB_PROJECT || env.CI_PROJECT_PATH || "";
  const api: GitLabApiCall = {
    apiUrl: gitlabApiUrl(env, "pipeline"),
    token: gitlabToken(env),
    fetchFn: fetchImpl,
    retry: createReportReadRetry({
      log: (line) => log(line),
      ...(sleep ? { sleep } : {}),
      ...(random ? { random } : {}),
    }),
  };
  const branch = env.CI_DEFAULT_BRANCH?.trim() || "main";
  const environment = flagValue(args, "environment") ||
    env.KIT_DEPLOY_ENVIRONMENT || "production";

  if (!api.token || !project) {
    logError(
      "report-default-branch: no GITLAB_TOKEN or project id, cannot read the default branch",
    );
    return 1;
  }
  const projectPath = `/projects/${encodeURIComponent(project)}`;

  // The branch head and its newest pipeline are the two facts that make the
  // line a report rather than a log: without them there is nothing to say.
  const head = await getJson<{ commit?: { id?: string } }>(
    api,
    `${projectPath}/repository/branches/${encodeURIComponent(branch)}`,
  );
  if (!head.ok) {
    logError(`report-default-branch: could not read ${branch}: ${head.message}`);
    return 1;
  }
  const sha = head.value.commit?.id ?? "";

  const pipelines = await getJson<Pipeline[]>(
    api,
    `${projectPath}/pipelines?ref=${encodeURIComponent(branch)}` +
      `&source=${CODE_SOURCE}&per_page=5`,
  );
  if (!pipelines.ok) {
    logError(
      `report-default-branch: could not list pipelines for ${branch}: ${pipelines.message}`,
    );
    return 1;
  }
  const latest = newestPush(pipelines.value);

  let reds: Pipeline[];
  try {
    const read = await gitlabPages<Pipeline>({
      ...api,
      path: `${projectPath}/pipelines?ref=${encodeURIComponent(branch)}` +
        `&source=${CODE_SOURCE}&status=failed`,
      pageSize: 100,
      error: `list reds on ${branch}`,
    });
    reds = read.items;
  } catch (error) {
    logError(
      `report-default-branch: could not read reds on ${branch}: ${errorMessage(error)}`,
    );
    return 1;
  }

  const inventory = await readFleetInventory({
    host: env.RIG_IMAGE_HOST?.trim() || DEFAULT_HOST,
    readRegistry: registryRead(registryFetchImpl ?? fetch),
  });
  log(renderLine({
    sha,
    head: latest
      ? { pipeline: latest.id, status: latest.status, sha: latest.sha }
      : null,
    lastRed: await newestLastRed(
      api,
      project,
      reds.filter((pipeline) => pipeline.source === CODE_SOURCE),
      environment,
      now,
      log,
    ),
    fleet: fleetToken(summarizeFleet(inventory)),
  }));
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main({
      args: process.argv.slice(2),
      env: process.env,
      fetchImpl: fetch,
    });
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
