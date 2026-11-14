import { describe, expect, it } from "vitest";
import { guardianLane } from "./daily-lanes.ts";
import { guardianSchedulePayload } from "./ensure-guardian-schedule.ts";

describe("guardianSchedulePayload", () => {
  it("creates a daily schedule gated by KIT_RUN_GUARDIAN", () => {
    const p = guardianSchedulePayload("main");
    expect(p.cron).toBe("0 6 * * *");
    expect(p.ref).toBe("main");
    expect(p.active).toBe(true);
    expect(p.variables).toEqual([{ key: "KIT_RUN_GUARDIAN", value: "1" }]);
  });

  it("takes its description and gate from the lane catalog", () => {
    const p = guardianSchedulePayload("main");
    expect(p.description).toBe(guardianLane.description);
    expect(p.description).toContain(guardianLane.jobs[0]);
    expect(p.variables).toEqual([guardianLane.gate]);
  });
});
