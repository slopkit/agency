#!/usr/bin/env node
/**
 * Create (or reconcile) the daily janitor survey pipeline schedule on the
 * current CI project. Idempotent: re-running it reuses the existing schedule
 * and deletes duplicate janitor schedules instead of stacking more.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run
 */
import {
  ensureSchedule,
  scheduleApi,
  schedulePayload,
  selectSchedules,
  type ScheduleRef,
} from "./pipeline-schedule.ts";

const REF = process.env.CI_DEFAULT_BRANCH || "main";
const CRON = "0 7 * * *";
const DESCRIPTION = "Daily janitor survey (kit:janitor-survey)";
const JANITOR_VARIABLE = { key: "KIT_RUN_JANITOR", value: "1" };
const dryRun = process.argv.includes("--dry-run");

export function janitorSchedulePayload(
  ref = REF,
  cron = CRON,
) {
  return schedulePayload({
    description: DESCRIPTION,
    variable: JANITOR_VARIABLE,
    ref,
    cron,
  });
}

export type { ScheduleRef };

export function selectJanitorSchedules(
  schedules: ScheduleRef[],
  description = DESCRIPTION,
): { keep: ScheduleRef | null; extras: ScheduleRef[] } {
  return selectSchedules(schedules, description);
}

async function main() {
  const { api, token, project } = scheduleApi();
  await ensureSchedule({
    api,
    token,
    project,
    payload: janitorSchedulePayload(),
    variable: JANITOR_VARIABLE,
    label: "janitor",
    dryRun,
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
