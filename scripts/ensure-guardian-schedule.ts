#!/usr/bin/env node
/**
 * Create (or reconcile) the daily guardian review pipeline schedule on the
 * current CI project. Idempotent: re-running it reuses the existing guardian
 * schedule and deletes duplicate guardian schedules instead of stacking more.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run
 */
import { defineDailySchedule } from "./pipeline-schedule.ts";

const guardianSchedule = defineDailySchedule({
  description: "Daily guardian review (kit:guardian-review)",
  variable: { key: "KIT_RUN_GUARDIAN", value: "1" },
  cron: "0 6 * * *",
  label: "guardian",
  ref: process.env.CI_DEFAULT_BRANCH || "main",
});

export const guardianSchedulePayload = guardianSchedule.payload;
export const selectGuardianSchedules = guardianSchedule.select;

if (import.meta.url === `file://${process.argv[1]}`) {
  guardianSchedule.ensure(process.argv.includes("--dry-run")).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
