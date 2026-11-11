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
import { defineDailySchedule } from "./pipeline-schedule.ts";

const webhookSchedule = defineDailySchedule({
  description: "Daily relay webhook refresh (kit:refresh-webhooks)",
  variable: { key: "KIT_RUN_WEBHOOK_REFRESH", value: "1" },
  cron: "0 5 * * *",
  label: "webhook",
  ref: process.env.CI_DEFAULT_BRANCH || "main",
});

export const webhookSchedulePayload = webhookSchedule.payload;
export const selectWebhookSchedules = webhookSchedule.select;

if (import.meta.url === `file://${process.argv[1]}`) {
  webhookSchedule.ensure(process.argv.includes("--dry-run")).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
