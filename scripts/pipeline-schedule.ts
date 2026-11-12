#!/usr/bin/env node
/**
 * One implementation of "create or reconcile this project's daily pipeline
 * schedule". The guardian, the relay webhook refresh, and the janitor survey
 * differ only in their description, cron, gate variable, and log label.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, CI_API_V4_URL, GITLAB_HOST
 *
 * Runs as a CI job, so the endpoint is the pipeline's: `gitlabApiUrl` in
 * pipeline mode, where `CI_API_V4_URL` outranks `GITLAB_HOST`.
 */

import { gitlabApiUrl } from "../src/gitlab/env.ts";

export type ScheduleVariable = { key: string; value: string };

export type ScheduleRef = { id: number; description?: string | null };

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

/** Keep the first schedule with this description; report the rest as extras. */
export function selectSchedules(
  schedules: ScheduleRef[],
  description: string,
): { keep: ScheduleRef | null; extras: ScheduleRef[] } {
  const matching = schedules.filter((s) => s.description === description);
  return { keep: matching[0] ?? null, extras: matching.slice(1) };
}

export function scheduleApi(env: NodeJS.ProcessEnv = process.env): {
  api: string;
  token: string;
  project: string;
} {
  return {
    api: gitlabApiUrl(env, "pipeline"),
    token: env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "",
    project: env.CI_PROJECT_ID || "",
  };
}

/**
 * Reconcile one schedule. Idempotent: a duplicate is deleted, a missing one is
 * created, and an existing one gets its gate variable re-asserted (an older
 * bootstrap may have created the cron without it).
 */
export async function ensureSchedule(opts: {
  api: string;
  token: string;
  project: string;
  payload: SchedulePayload;
  variable: ScheduleVariable;
  label: string;
  dryRun?: boolean;
  log?: (message: string) => void;
}): Promise<void> {
  const log = opts.log ?? console.log;
  if (!opts.token) throw new Error("GITLAB_TOKEN required");
  if (!opts.project) throw new Error("CI_PROJECT_ID required");
  const base = `${opts.api}/projects/${
    encodeURIComponent(opts.project)
  }/pipeline_schedules`;
  const auth = { "PRIVATE-TOKEN": opts.token };

  if (opts.dryRun) {
    log(`would ensure ${opts.label} schedule ${JSON.stringify(opts.payload)}`);
    return;
  }

  const listRes = await fetch(`${base}?per_page=100`, { headers: auth });
  if (!listRes.ok) {
    throw new Error(`list schedules: ${listRes.status} ${await listRes.text()}`);
  }
  const schedules = await listRes.json() as ScheduleRef[];
  const { keep, extras } = selectSchedules(
    schedules,
    opts.payload.description,
  );

  for (const extra of extras) {
    const res = await fetch(`${base}/${extra.id}`, {
      method: "DELETE",
      headers: auth,
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(
        `delete duplicate ${opts.label} schedule ${extra.id}: ${res.status} ${
          await res.text()
        }`,
      );
    }
    log(`deleted duplicate ${opts.label} schedule id=${extra.id}`);
  }

  if (!keep) {
    const res = await fetch(base, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(opts.payload),
    });
    if (res.status !== 201) {
      throw new Error(`create schedule: ${res.status} ${await res.text()}`);
    }
    const created = await res.json() as { id: number };
    log(`created ${opts.label} schedule id=${created.id}`);
    return;
  }

  const varRes = await fetch(`${base}/${keep.id}/variables`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ ...opts.variable, variable_type: "env_var" }),
  });
  if (!varRes.ok && varRes.status !== 400) {
    throw new Error(
      `set ${opts.variable.key}: ${varRes.status} ${await varRes.text()}`,
    );
  }
  log(`${opts.label} schedule id=${keep.id} present (vars ensured)`);
}

/** The four facts that make one daily cron different from the next. */
export type DailyScheduleConfig = {
  description: string;
  variable: ScheduleVariable;
  cron: string;
  /** Names this schedule in retry and log messages, e.g. `janitor`. */
  label: string;
  /** Ref the cron runs on; resolved from `CI_DEFAULT_BRANCH` when absent. */
  ref?: string;
};

/**
 * One daily cron: the payload and duplicate-selection a test asserts, and the
 * `ensure` call the role's script runs. Each `ensure-*-schedule.ts` is a
 * separate CI job, but nothing about it is role-specific beyond this config.
 */
export function defineDailySchedule(config: DailyScheduleConfig) {
  const payload = (
    ref: string | undefined = config.ref,
    cron: string = config.cron,
  ): SchedulePayload =>
    schedulePayload({
      description: config.description,
      variable: config.variable,
      ref,
      cron,
    });

  const select = (
    schedules: ScheduleRef[],
    description: string = config.description,
  ): { keep: ScheduleRef | null; extras: ScheduleRef[] } =>
    selectSchedules(schedules, description);

  return {
    payload,
    select,
    /** Reconcile this cron on the current project. Idempotent. */
    async ensure(dryRun = false): Promise<void> {
      const { api, token, project } = scheduleApi();
      await ensureSchedule({
        api,
        token,
        project,
        payload: payload(),
        variable: config.variable,
        label: config.label,
        dryRun,
      });
    },
  };
}
