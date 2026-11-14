#!/usr/bin/env node
/**
 * Create (or reconcile) the daily janitor review pipeline schedule on the
 * current CI project. Idempotent: re-running it reuses the lane's own row and
 * deletes a leftover naming a janitor job under another description — the
 * `Daily janitor survey (kit:janitor-survey)` row an older bootstrap left
 * behind, which every 07:03 deployed production on an unchanged commit.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run
 */
import { janitorLane } from "./daily-lanes.ts";
import { defineDailySchedule } from "./pipeline-schedule.ts";

const janitorSchedule = defineDailySchedule(janitorLane);

export const janitorSchedulePayload = janitorSchedule.payload;

if (import.meta.url === `file://${process.argv[1]}`) {
  janitorSchedule.ensure(process.argv.includes("--dry-run")).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
