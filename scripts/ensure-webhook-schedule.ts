#!/usr/bin/env node
/**
 * Create (or reconcile) the daily relay webhook refresh pipeline schedule on
 * the current CI project. Idempotent: re-running it reuses the lane's own row
 * and deletes a leftover naming a webhook job under another description.
 *
 * Runs one hour before the guardian and the janitor so the daily crons do not
 * collide.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run
 */
import { webhookLane } from "./daily-lanes.ts";
import { defineDailySchedule } from "./pipeline-schedule.ts";

const webhookSchedule = defineDailySchedule(webhookLane);

export const webhookSchedulePayload = webhookSchedule.payload;

if (import.meta.url === `file://${process.argv[1]}`) {
  webhookSchedule.ensure(process.argv.includes("--dry-run")).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
