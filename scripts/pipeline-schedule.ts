#!/usr/bin/env node
/**
 * One implementation of "create or reconcile this project's daily pipeline
 * schedule". The guardian, the relay webhook refresh, and the janitor survey
 * differ only in the lane they take from `daily-lanes.ts`.
 *
 * Reconcile leaves exactly the rows this lane owns: its own description is kept
 * (created if absent, gate variable re-asserted), a copy of that description is
 * deleted, and a row naming one of the lane's jobs under another description is
 * deleted with one line naming what went. A row naming another lane's job is not
 * touched, and a row naming a `kit:` job no lane owns fails the run before
 * anything is deleted — a red is how a leftover reaches a person instead of a
 * green that hides it.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, CI_API_V4_URL, GITLAB_HOST
 *
 * Runs as a CI job, so the endpoint is the pipeline's: `gitlabApiUrl` in
 * pipeline mode, where `CI_API_V4_URL` outranks `GITLAB_HOST`.
 */

import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { gitlabFetch, gitlabRequest } from "../src/gitlab/http.ts";
import {
  attributeSchedules,
  DAILY_LANES,
  type DailyLane,
  type ScheduleLeftover,
  type ScheduleRef,
  type ScheduleVariable,
} from "./daily-lanes.ts";

export type { ScheduleRef, ScheduleVariable };

export type SchedulePayload = {
  description: string;
  ref: string;
  cron: string;
  cron_timezone: string;
  active: boolean;
  variables: ScheduleVariable[];
};

export function schedulePayload(opts: {
  description: string;
  variable: ScheduleVariable;
  ref?: string;
  cron?: string;
}): SchedulePayload {
  return {
    description: opts.description,
    ref: opts.ref ?? process.env.CI_DEFAULT_BRANCH ?? "main",
    cron: opts.cron ?? "0 6 * * *",
    cron_timezone: "UTC",
    active: true,
    variables: [opts.variable],
  };
}

export function scheduleApi(env: NodeJS.ProcessEnv = process.env): {
  api: string;
  token: string;
  project: string;
} {
  return {
    api: gitlabApiUrl(env, "pipeline"),
    token: gitlabToken(env),
    project: env.CI_PROJECT_ID || "",
  };
}

/** Injected so a test reads the reconcile without HTTP. */
export type ScheduleFetch = typeof fetch;

/** The resolved endpoint, credential and fetch the reconcile's calls share. */
type GitLabScheduleCall = {
  apiUrl: string;
  token: string;
  fetchFn: ScheduleFetch;
};

export type EnsureScheduleOpts = {
  api: string;
  token: string;
  project: string;
  lane: DailyLane;
  payload: SchedulePayload;
  /** The catalog an unattributable `kit:` row is measured against. */
  lanes?: readonly DailyLane[];
  /**
   * Read and report, change nothing. A deletion cannot be undone, so the pass
   * that names it before it happens is part of the reconcile, not a nicety.
   */
  dryRun?: boolean;
  log?: (message: string) => void;
  fetch?: ScheduleFetch;
};

/**
 * Reconcile one lane's schedule. Idempotent: a leftover or a duplicate is
 * deleted, a missing row is created, and an existing row gets its gate variable
 * re-asserted (an older bootstrap may have created the cron without it).
 */
export async function ensureSchedule(opts: EnsureScheduleOpts): Promise<void> {
  const log = opts.log ?? console.log;
  const doFetch = opts.fetch ?? fetch;
  if (!opts.token) throw new Error("GITLAB_TOKEN required");
  if (!opts.project) throw new Error("CI_PROJECT_ID required");

  const { lane } = opts;
  // The path is the project listing, not a whole URL: the request home builds
  // the URL, the auth header and the timeout, so this file names neither.
  const base = `/projects/${
    encodeURIComponent(opts.project)
  }/pipeline_schedules`;
  const call = { apiUrl: opts.api, token: opts.token, fetchFn: doFetch };

  // A dry run still reads. Its job is to name the deletion before it happens.
  const schedules = await gitlabRequest<ScheduleRef[]>({
    ...call,
    path: `${base}?per_page=100`,
    error: "list schedules",
  }) ?? [];
  const attribution = attributeSchedules(
    schedules,
    lane,
    opts.lanes ?? DAILY_LANES,
  );

  // Before anything is deleted: a row this repo cannot attribute is a person's
  // decision, not this script's. A dry run reports the whole picture first and
  // then fails, so the pass that exists to explain the project does not go
  // silent exactly when there is something to explain.
  const unowned = unownedRows(attribution.unowned);
  if (unowned && !opts.dryRun) throw new Error(unowned);

  for (const duplicate of attribution.duplicates) {
    if (opts.dryRun) {
      log(`would delete duplicate ${lane.label} schedule id=${duplicate.id}`);
      continue;
    }
    await deleteSchedule(call, base, lane, duplicate.id);
    log(`deleted duplicate ${lane.label} schedule id=${duplicate.id}`);
  }

  for (const { schedule, job } of attribution.leftovers) {
    // The list endpoint carries no variables, so the row's gate — or the fact
    // that it has none — is one detail read, taken only for a row going away.
    const gate = await leftoverGate(call, base, schedule.id, lane);
    const line = `leftover ${lane.label} schedule id=${schedule.id} description=${
      JSON.stringify(schedule.description ?? "")
    } job=${job} ${gate}`;
    if (opts.dryRun) {
      log(`would delete ${line}`);
      continue;
    }
    await deleteSchedule(call, base, lane, schedule.id);
    log(`deleted ${line}`);
  }

  if (opts.dryRun) {
    log(
      `would ensure ${lane.label} schedule ${JSON.stringify(opts.payload)}`,
    );
    if (unowned) throw new Error(unowned);
    return;
  }

  if (!attribution.own) {
    const res = await gitlabFetch({
      ...call,
      path: base,
      method: "POST",
      body: opts.payload,
    });
    if (res.status !== 201) {
      throw new Error(`create schedule: ${res.status} ${await res.text()}`);
    }
    const created = await res.json() as { id: number };
    log(`created ${lane.label} schedule id=${created.id}`);
    return;
  }

  const own = attribution.own;
  const varRes = await gitlabFetch({
    ...call,
    path: `${base}/${own.id}/variables`,
    method: "POST",
    body: { ...lane.gate, variable_type: "env_var" },
  });
  if (!varRes.ok && varRes.status !== 400) {
    throw new Error(
      `set ${lane.gate.key}: ${varRes.status} ${await varRes.text()}`,
    );
  }
  log(`${lane.label} schedule id=${own.id} present (vars ensured)`);
}

/**
 * The failure a `kit:` row no lane owns deserves, or `null` when there is none.
 *
 * A name this repo cannot attribute is a row it should have removed, so the run
 * fails rather than passing green over it.
 */
function unownedRows(rows: readonly ScheduleLeftover[]): string | null {
  if (rows.length === 0) return null;
  return `no lane owns a schedule naming a kit: job: ${
    rows.map(({ schedule, job }) =>
      `id=${schedule.id} job=${job} description=${
        JSON.stringify(schedule.description ?? "")
      }`
    ).join("; ")
  }; give the job to a lane in scripts/daily-lanes.ts or delete the row`;
}

async function deleteSchedule(
  call: GitLabScheduleCall,
  base: string,
  lane: DailyLane,
  id: number,
): Promise<void> {
  await gitlabRequest({
    ...call,
    path: `${base}/${id}`,
    method: "DELETE",
    allowStatus: [404],
    parse: "none",
    error: `delete ${lane.label} schedule ${id}`,
  });
}

/**
 * The gate variable a row carries, as the deletion line spells it.
 *
 * `gate=none` is a fact about the row, not a guess: it is what the leftover that
 * deployed production carried, and the reason a rule keyed on the variable would
 * never have found it.
 */
async function leftoverGate(
  call: GitLabScheduleCall,
  base: string,
  id: number,
  lane: DailyLane,
): Promise<string> {
  const row = await gitlabRequest<{ variables?: ScheduleVariable[] }>({
    ...call,
    path: `${base}/${id}`,
    error: `read schedule ${id} before deleting it`,
  }) ?? {};
  const gate = (row.variables ?? []).find((v) => v.key === lane.gate.key);
  return gate ? `gate=${gate.key}=${gate.value}` : "gate=none";
}

/**
 * Whether this run only reports: `--dry-run` locally, or `KIT_SCHEDULE_DRY_RUN=1`
 * for the CI job, which takes no arguments. Both read the project and print the
 * same lines a real pass would write, and change nothing.
 */
export function scheduleDryRun(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return argv.includes("--dry-run") || env.KIT_SCHEDULE_DRY_RUN === "1";
}

/**
 * One daily cron, as its lane declares it in the catalog: the payload a test
 * asserts and the `ensure` call the lane's script runs.
 *
 * Each `ensure-*-schedule.ts` is a separate CI job, but nothing about it is
 * role-specific beyond which lane it names.
 */
export function defineDailySchedule(lane: DailyLane) {
  const payload = (
    ref: string = process.env.CI_DEFAULT_BRANCH || "main",
    cron: string = lane.cron,
  ): SchedulePayload =>
    schedulePayload({
      description: lane.description,
      variable: lane.gate,
      ref,
      cron,
    });

  return {
    payload,
    /** Reconcile this lane's cron on the current project. Idempotent. */
    async ensure(dryRun = false): Promise<void> {
      const { api, token, project } = scheduleApi();
      await ensureSchedule({
        api,
        token,
        project,
        lane,
        payload: payload(),
        dryRun,
      });
    },
  };
}
