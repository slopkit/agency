import { describe, expect, it } from "vitest";
import { guardianSchedulePayload } from "./ensure-guardian-schedule.ts";

describe("guardianSchedulePayload", () => {
  it("creates a daily schedule", () => {
    const p = guardianSchedulePayload("main");
    expect(p.cron).toBe("0 6 * * *");
    expect(p.ref).toBe("main");
    expect(p.active).toBe(true);
    expect(p.variables).toBeUndefined();
  });
});
