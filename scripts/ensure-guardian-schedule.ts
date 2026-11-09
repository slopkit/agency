#!/usr/bin/env node
/**
 * Create (or reconcile) the daily guardian review pipeline schedule on the
 * current CI project. Idempotent: re-running it reuses the existing guardian
 * schedule and deletes duplicate guardian schedules instead of stacking more.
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
const CRON = "0 6 * * *";
const DESCRIPTION = "Daily guardian review (kit:guardian-review)";
const GUARDIAN_VARIABLE = { key: "KIT_RUN_GUARDIAN", value: "1" };
const dryRun = process.argv.includes("--dry-run");

export function guardianSchedulePayload(
  ref = REF,
  cron = CRON,
) {
  return schedulePayload({
    description: DESCRIPTION,
    variable: GUARDIAN_VARIABLE,
    ref,
    cron,
  });
}

export type { ScheduleRef };

/**
 * Reconcile an existing schedule list: keep the first guardian schedule and
 * report the rest as duplicates to delete.
 */
export function selectGuardianSchedules(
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
    payload: guardianSchedulePayload(),
    variable: GUARDIAN_VARIABLE,
    label: "guardian",
    dryRun,
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
