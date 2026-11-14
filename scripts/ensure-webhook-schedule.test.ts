import { describe, expect, it } from "vitest";
import { webhookLane } from "./daily-lanes.ts";
import { webhookSchedulePayload } from "./ensure-webhook-schedule.ts";

describe("webhookSchedulePayload", () => {
  it("creates a daily schedule gated by KIT_RUN_WEBHOOK_REFRESH", () => {
    const p = webhookSchedulePayload("main");
    expect(p.cron).toBe("0 5 * * *");
    expect(p.ref).toBe("main");
    expect(p.active).toBe(true);
    expect(p.variables).toEqual([
      { key: "KIT_RUN_WEBHOOK_REFRESH", value: "1" },
    ]);
  });

  it("runs one hour before the guardian so the crons do not collide", () => {
    expect(webhookSchedulePayload().cron).toBe("0 5 * * *");
  });

  it("takes its description and gate from the lane catalog", () => {
    const p = webhookSchedulePayload("main");
    expect(p.description).toBe(webhookLane.description);
    expect(p.description).toContain(webhookLane.jobs[0]);
    expect(p.variables).toEqual([webhookLane.gate]);
  });
});
