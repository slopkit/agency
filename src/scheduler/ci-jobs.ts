/**
 * Start a project's manual daily CI job from the relay.
 *
 * The daily roles are manual jobs on default-branch pipelines
 * (`templates/gitlab-ci/agentic.yml`). The relay finds the job in the newest
 * such pipeline that carries it and plays it; a job that already ran there
 * (yesterday's play) is retried, which runs the same job again on that commit.
 * No pipeline is created: a new default-branch pipeline would run the
 * project's deploy as well.
 *
 * A project without the job in its recent pipelines has not asked for this
 * role (its `KIT_DAILY_JOBS` does not name it) or has not run a pipeline since
 * it did; either way there is nothing to start, and the caller says so.
 */
import { gitlabFetch } from "../gitlab/http.ts";

type Pipeline = { id: number; source?: string };
type Job = { id: number; name: string; status: string; web_url?: string };

/** Pipelines looked at, newest first, before the job counts as absent. */
const PIPELINE_LOOKBACK = 5;

/** Statuses of a job that is already on its way: playing it again would fail. */
const UNDER_WAY = new Set([
  "created",
  "waiting_for_resource",
  "preparing",
  "pending",
  "running",
]);

export type CiJobOutcome =
  | { started: true; detail: string }
  | { started: false; detail: string };

export type PlayCiJobsOpts = {
  apiUrl: string;
  token: string;
  projectId: string;
  ref: string;
  /** Job names, all started from the same pipeline. */
  jobs: readonly string[];
  fetchFn?: typeof fetch;
};

export async function playCiJobs(opts: PlayCiJobsOpts): Promise<CiJobOutcome> {
  const call = async <T>(path: string, method = "GET"): Promise<T> => {
    const res = await gitlabFetch({
      apiUrl: opts.apiUrl,
      token: opts.token,
      path,
      method,
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
    });
    if (!res.ok) throw new Error(`${method} ${path.split("?")[0]}: HTTP ${res.status}`);
    return await res.json() as T;
  };
  const project = `/projects/${encodeURIComponent(opts.projectId)}`;
  const pipelines = (await call<Pipeline[]>(
    `${project}/pipelines?ref=${encodeURIComponent(opts.ref)}` +
      `&order_by=id&sort=desc&per_page=${PIPELINE_LOOKBACK * 2}`,
  )).filter((p) => p.source !== "schedule").slice(0, PIPELINE_LOOKBACK);

  for (const pipeline of pipelines) {
    const jobs = await call<Job[]>(`${project}/pipelines/${pipeline.id}/jobs?per_page=100`);
    const found = opts.jobs.map((name) => jobs.find((job) => job.name === name));
    if (found.some((job) => !job)) continue;
    const lines: string[] = [];
    for (const job of found as Job[]) {
      lines.push(`${job.name}=${await start(job)}`);
    }
    return { started: true, detail: `pipeline=${pipeline.id} ${lines.join(" ")}` };
  }
  return {
    started: false,
    detail: `no ${opts.jobs.join("+")} in the last ${pipelines.length} ${opts.ref} pipelines`,
  };

  async function start(job: Job): Promise<string> {
    if (UNDER_WAY.has(job.status)) return `${job.id}:already-${job.status}`;
    if (job.status === "manual") {
      const played = await call<Job>(`${project}/jobs/${job.id}/play`, "POST");
      return `${played.id}:played`;
    }
    // A finished job (yesterday's run) is retried. GitLab may hand back the
    // retry as a fresh manual job, which then needs its own play.
    const retried = await call<Job>(`${project}/jobs/${job.id}/retry`, "POST");
    if (retried.status === "manual") {
      const played = await call<Job>(`${project}/jobs/${retried.id}/play`, "POST");
      return `${played.id}:retried+played`;
    }
    return `${retried.id}:retried`;
  }
}
