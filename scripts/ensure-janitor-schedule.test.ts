import { describe, expect, it } from "vitest";
import {
  janitorSchedulePayload,
  selectJanitorSchedules,
} from "./ensure-janitor-schedule.ts";

describe("janitorSchedulePayload", () => {
  it("creates a daily schedule gated by KIT_RUN_JANITOR", () => {
    const p = janitorSchedulePayload("main");
    expect(p.cron).toBe("0 7 * * *");
    expect(p.ref).toBe("main");
    expect(p.active).toBe(true);
    expect(p.variables).toEqual([{ key: "KIT_RUN_JANITOR", value: "1" }]);
  });
});

describe("selectJanitorSchedules", () => {
  const janitor = "Daily janitor review (kit:janitor-review)";

  it("returns no keep when there is no janitor schedule", () => {
    const { keep, extras } = selectJanitorSchedules([
      { id: 1, description: "Other" },
    ]);
    expect(keep).toBeNull();
    expect(extras).toEqual([]);
  });

  it("keeps the first and flags duplicates as extras", () => {
    const { keep, extras } = selectJanitorSchedules([
      { id: 8, description: janitor },
      { id: 9, description: janitor },
    ]);
    expect(keep?.id).toBe(8);
    expect(extras.map((s) => s.id)).toEqual([9]);
  });
});
