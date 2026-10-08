import { describe, expect, it } from "vitest";
import {
  guardianSchedulePayload,
  selectGuardianSchedules,
} from "./ensure-guardian-schedule.ts";

describe("guardianSchedulePayload", () => {
  it("creates a daily schedule gated by KIT_RUN_GUARDIAN", () => {
    const p = guardianSchedulePayload("main");
    expect(p.cron).toBe("0 6 * * *");
    expect(p.ref).toBe("main");
    expect(p.active).toBe(true);
    expect(p.variables).toEqual([{ key: "KIT_RUN_GUARDIAN", value: "1" }]);
  });
});

describe("selectGuardianSchedules", () => {
  const guardian = "Daily guardian review (kit:guardian-review)";

  it("returns no keep when there is no guardian schedule", () => {
    const { keep, extras } = selectGuardianSchedules([
      { id: 1, description: "Other" },
    ]);
    expect(keep).toBeNull();
    expect(extras).toEqual([]);
  });

  it("keeps the first and flags duplicates as extras", () => {
    const { keep, extras } = selectGuardianSchedules([
      { id: 8, description: guardian },
      { id: 9, description: guardian },
    ]);
    expect(keep?.id).toBe(8);
    expect(extras.map((s) => s.id)).toEqual([9]);
  });
});
