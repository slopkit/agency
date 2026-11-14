import { describe, expect, it } from "vitest";
import {
  attributeSchedules,
  DAILY_LANES,
  janitorLane,
  kitJobNames,
  type ScheduleRef,
} from "./daily-lanes.ts";

/**
 * The fixture is the list endpoint's shape — `id` and `description`, no
 * `variables` — because that is what production reads. The rows below are the
 * ones `slopkit/agency` actually carried on 2026-11-14.
 */
const SURVEY = { id: 18, description: "Daily janitor survey (kit:janitor-survey)" };
const REVIEW = { id: 20, description: "Daily janitor review (kit:janitor-review)" };

function attribute(schedules: ScheduleRef[]) {
  return attributeSchedules(schedules, janitorLane);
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
    const out = attribute([REVIEW]);
    expect(out.own?.id).toBe(20);
    expect(out.leftovers).toEqual([]);
    expect(out.unowned).toEqual([]);
  });

  it("keeps the first copy of the lane's description and flags the rest", () => {
    const out = attribute([REVIEW, { ...REVIEW, id: 21 }]);
    expect(out.own?.id).toBe(20);
    expect(out.duplicates.map((s) => s.id)).toEqual([21]);
  });

  it("calls the empty-variable survey row this lane's leftover, by job name", () => {
    // The row that deployed production for nothing: no variables, so only the
    // description says whose it is.
    const out = attribute([SURVEY, REVIEW]);
    expect(out.own?.id).toBe(20);
    expect(out.leftovers).toEqual([{ schedule: SURVEY, job: "kit:janitor-survey" }]);
  });

  it("treats any other description naming this lane's job as a leftover", () => {
    const row = { id: 7, description: "Nightly tidy (kit:janitor-review)" };
    // Not the lane's own string, so there is no row to keep; but the job it
    // names is this lane's, so the row is this lane's to remove.
    const out = attribute([row]);
    expect(out.own).toBeNull();
    expect(out.leftovers).toEqual([{ schedule: row, job: "kit:janitor-review" }]);
  });

  it("leaves another lane's job untouched and unmentioned", () => {
    const out = attribute([
      { id: 13, description: "Daily guardian review (kit:guardian-review)" },
      REVIEW,
    ]);
    expect(out.own?.id).toBe(20);
    expect(out.leftovers).toEqual([]);
    expect(out.unowned).toEqual([]);
    expect(out.foreign).toEqual([{
      schedule: { id: 13, description: "Daily guardian review (kit:guardian-review)" },
      job: "kit:guardian-review",
      lane: "guardian",
    }]);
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
    const maintenance = {
      id: 1,
      description: "Daily maintenance (cleanup + steward)",
    };
    const out = attribute([maintenance, REVIEW]);
    expect(out.unattributed).toEqual([maintenance]);
    expect(out.leftovers).toEqual([]);
    expect(out.unowned).toEqual([]);
  });

  it("gives the janitor its job and no other lane's", () => {
    const owners = DAILY_LANES.flatMap((lane) =>
      lane.jobs.map((job) => ({ job, lane: lane.label }))
    );
    expect(owners.filter((o) => o.job === "kit:janitor-survey")).toEqual([
      { job: "kit:janitor-survey", lane: "janitor" },
    ]);
    expect(owners.filter((o) => o.job === "kit:guardian-review")).toEqual([
      { job: "kit:guardian-review", lane: "guardian" },
    ]);
  });
});
