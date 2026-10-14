import { describe, expect, it } from "vitest";
import {
  selectWebhookSchedules,
  webhookSchedulePayload,
} from "./ensure-webhook-schedule.ts";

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
});

describe("selectWebhookSchedules", () => {
  const refresh = "Daily relay webhook refresh (kit:refresh-webhooks)";

  it("returns no keep when there is no refresh schedule", () => {
    const { keep, extras } = selectWebhookSchedules([
      { id: 1, description: "Other" },
    ]);
    expect(keep).toBeNull();
    expect(extras).toEqual([]);
  });

  it("keeps the first and flags duplicates as extras", () => {
    const { keep, extras } = selectWebhookSchedules([
      { id: 8, description: refresh },
      { id: 9, description: refresh },
    ]);
    expect(keep?.id).toBe(8);
    expect(extras.map((s) => s.id)).toEqual([9]);
  });
});
