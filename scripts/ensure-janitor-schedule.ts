#!/usr/bin/env node
/**
 * Create (or reconcile) the daily janitor review pipeline schedule on the
 * current CI project. Idempotent: re-running it reuses the existing schedule
 * and deletes duplicate janitor schedules instead of stacking more.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run
 */
import { defineDailySchedule } from "./pipeline-schedule.ts";

const janitorSchedule = defineDailySchedule({
  description: "Daily janitor review (kit:janitor-review)",
  variable: { key: "KIT_RUN_JANITOR", value: "1" },
  cron: "0 7 * * *",
  label: "janitor",
  ref: process.env.CI_DEFAULT_BRANCH || "main",
});

export const janitorSchedulePayload = janitorSchedule.payload;
export const selectJanitorSchedules = janitorSchedule.select;

if (import.meta.url === `file://${process.argv[1]}`) {
  janitorSchedule.ensure(process.argv.includes("--dry-run")).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
