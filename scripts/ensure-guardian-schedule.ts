#!/usr/bin/env node
/**
 * Create (or reconcile) the daily guardian review pipeline schedule on the
 * current CI project. Idempotent: re-running it reuses the lane's own row,
 * re-asserts its gate variable, and deletes a leftover naming a guardian job
 * under another description.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run
 */
import { guardianLane } from "./daily-lanes.ts";
import { defineDailySchedule } from "./pipeline-schedule.ts";

const guardianSchedule = defineDailySchedule(guardianLane);

export const guardianSchedulePayload = guardianSchedule.payload;

if (import.meta.url === `file://${process.argv[1]}`) {
  guardianSchedule.ensure(process.argv.includes("--dry-run")).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
