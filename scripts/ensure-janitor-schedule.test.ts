import { describe, expect, it } from "vitest";
import { janitorLane } from "./daily-lanes.ts";
import { janitorSchedulePayload } from "./ensure-janitor-schedule.ts";

describe("janitorSchedulePayload", () => {
  it("creates a daily schedule gated by KIT_RUN_JANITOR", () => {
    const p = janitorSchedulePayload("main");
    expect(p.cron).toBe("0 7 * * *");
    expect(p.ref).toBe("main");
    expect(p.active).toBe(true);
    expect(p.variables).toEqual([{ key: "KIT_RUN_JANITOR", value: "1" }]);
  });

  it("takes its description and gate from the lane catalog", () => {
    // The catalog is what attributes a row on the next reconcile, so the
    // payload a bootstrap writes has to be the catalog's own string.
    const p = janitorSchedulePayload("main");
    expect(p.description).toBe(janitorLane.description);
    expect(p.description).toContain(janitorLane.jobs[0]);
    expect(p.variables).toEqual([janitorLane.gate]);
  });
});
