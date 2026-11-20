#!/usr/bin/env node
/**
 * Create (or reconcile) the daily indexer pipeline schedule on the current CI
 * project. Idempotent: re-running it reuses the lane's own row and deletes a
 * leftover naming an indexer job under another description.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run, or KIT_SCHEDULE_DRY_RUN=1 in a job.
 */
import { indexerLane } from "./daily-lanes.ts";
import { defineDailySchedule, scheduleDryRun } from "./pipeline-schedule.ts";

const indexerSchedule = defineDailySchedule(indexerLane);

export const indexerSchedulePayload = indexerSchedule.payload;

if (import.meta.url === `file://${process.argv[1]}`) {
  indexerSchedule.ensure(scheduleDryRun()).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
