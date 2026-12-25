import { describe, expect, it } from "vitest";
import {
  attributeSchedules,
  DAILY_LANES,
  kitJobNames,
  RETIRED_JOBS,
  type DailyLane,
  type ScheduleRef,
  webhookLane,
} from "./daily-lanes.ts";

/**
 * The fixture is the list endpoint's shape — `id` and `description`, no
 * `variables` — because that is what production reads. `SURVEY` and the
 * guardian row are rows `slopkit/agency` actually carried.
 */
const SURVEY = { id: 18, description: "Daily janitor survey (kit:janitor-survey)" };
const GUARDIAN = { id: 13, description: "Daily guardian review (kit:guardian-review)" };
const REFRESH = { id: 12, description: webhookLane.description };

/** A second lane, so the foreign-row rule has another lane to point at. */
const other: DailyLane = {
  label: "other",
  description: "Daily other (kit:other-job)",
  cron: "0 4 * * *",
  gate: { key: "KIT_RUN_OTHER", value: "1" },
  jobs: ["kit:other-job"],
};
const LANES = [webhookLane, other];

function attribute(schedules: ScheduleRef[]) {
  return attributeSchedules(schedules, webhookLane, LANES);
}

describe("kitJobNames", () => {
  it("reads the job name a description carries", () => {
    expect(kitJobNames(SURVEY.description)).toEqual(["kit:janitor-survey"]);
  });

  it("is empty for a description that names no job, or no description at all", () => {
    expect(kitJobNames("Daily maintenance (cleanup + steward)")).toEqual([]);
    expect(kitJobNames(null)).toEqual([]);
    expect(kitJobNames(undefined)).toEqual([]);
  });
});

describe("attributeSchedules", () => {
  it("keeps the lane's own row and reports it present", () => {
    const out = attribute([REFRESH]);
    expect(out.own?.id).toBe(12);
    expect(out.leftovers).toEqual([]);
    expect(out.unowned).toEqual([]);
  });

  it("keeps the first copy of the lane's description and flags the rest", () => {
    const out = attribute([REFRESH, { ...REFRESH, id: 21 }]);
    expect(out.own?.id).toBe(12);
    expect(out.duplicates.map((s) => s.id)).toEqual([21]);
  });

  it("treats any other description naming this lane's job as a leftover", () => {
    const row = { id: 7, description: "Nightly hooks (kit:refresh-webhooks)" };
    const out = attribute([row]);
    expect(out.own).toBeNull();
    expect(out.leftovers).toEqual([{ schedule: row, job: "kit:refresh-webhooks" }]);
  });

  it("calls a row naming a job the relay now starts a leftover of any lane", () => {
    // These jobs no longer run on a schedule, so their rows would start an
    // empty pipeline every day; whichever lane reconciles first removes them.
    const out = attribute([SURVEY, GUARDIAN, REFRESH]);
    expect(out.own?.id).toBe(12);
    expect(out.leftovers).toEqual([
      { schedule: SURVEY, job: "kit:janitor-survey" },
      { schedule: GUARDIAN, job: "kit:guardian-review" },
    ]);
    expect(out.unowned).toEqual([]);
  });

  it("leaves another lane's job untouched and unmentioned", () => {
    const row = { id: 40, description: other.description };
    const out = attribute([row, REFRESH]);
    expect(out.leftovers).toEqual([]);
    expect(out.unowned).toEqual([]);
    expect(out.foreign).toEqual([{ schedule: row, job: "kit:other-job", lane: "other" }]);
  });

  it("fails the reconcile on a kit: job no lane owns", () => {
    const out = attribute([{ id: 31, description: "Secrets guard (kit:assert-secrets)" }]);
    expect(out.unowned).toEqual([{
      schedule: { id: 31, description: "Secrets guard (kit:assert-secrets)" },
      job: "kit:assert-secrets",
    }]);
    expect(out.leftovers).toEqual([]);
  });

  it("leaves a row naming no kit: job in place, without failing", () => {
    const maintenance = { id: 1, description: "Daily maintenance (cleanup + steward)" };
    const out = attribute([maintenance, REFRESH]);
    expect(out.unattributed).toEqual([maintenance]);
    expect(out.leftovers).toEqual([]);
    expect(out.unowned).toEqual([]);
  });

  it("gives no lane a retired job", () => {
    const claimed = DAILY_LANES.flatMap((lane) => lane.jobs);
    for (const job of RETIRED_JOBS) expect(claimed).not.toContain(job);
  });
});
