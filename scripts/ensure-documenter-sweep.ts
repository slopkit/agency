#!/usr/bin/env node
/**
 * Create (or reconcile) the daily documentation sweep pipeline schedule on the
 * current CI project. Idempotent, and shares the reconcile with the other daily
 * lanes: its own row is kept, a copy is deleted, and a row naming
 * `kit:documenter-sweep` under another description is deleted with one line
 * naming what went.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run, or KIT_SCHEDULE_DRY_RUN=1 in a job.
 */
import { documenterLane } from "./daily-lanes.ts";
import { defineDailySchedule, scheduleDryRun } from "./pipeline-schedule.ts";

const documenterSchedule = defineDailySchedule(documenterLane);

export const documenterSchedulePayload = documenterSchedule.payload;

if (import.meta.url === `file://${process.argv[1]}`) {
  documenterSchedule.ensure(scheduleDryRun()).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
