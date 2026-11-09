#!/usr/bin/env node
/**
 * Create (or reconcile) the daily relay webhook refresh pipeline schedule on
 * the current CI project. Idempotent: re-running it reuses the existing
 * schedule and deletes duplicate ones instead of stacking more.
 *
 * Runs one hour before the guardian and the janitor so the daily crons do not
 * collide.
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
const CRON = "0 5 * * *";
const DESCRIPTION = "Daily relay webhook refresh (kit:refresh-webhooks)";
const REFRESH_VARIABLE = { key: "KIT_RUN_WEBHOOK_REFRESH", value: "1" };
const dryRun = process.argv.includes("--dry-run");

export function webhookSchedulePayload(
  ref = REF,
  cron = CRON,
) {
  return schedulePayload({
    description: DESCRIPTION,
    variable: REFRESH_VARIABLE,
    ref,
    cron,
  });
}

export type { ScheduleRef };

/**
 * Reconcile an existing schedule list: keep the first refresh schedule and
 * report the rest as duplicates to delete.
 */
export function selectWebhookSchedules(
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
    payload: webhookSchedulePayload(),
    variable: REFRESH_VARIABLE,
    label: "webhook",
    dryRun,
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
