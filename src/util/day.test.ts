import { describe, expect, it } from "vitest";
import { utcDay } from "./day.ts";

describe("utcDay", () => {
  it("answers the UTC calendar day, not the local one", () => {
    // 23:30 UTC is already the next day in most of Europe and still the same
    // day in the Americas; a run's day is the UTC one either way.
    expect(utcDay(new Date("2026-12-04T23:30:00Z"))).toBe("2026-12-04");
    expect(utcDay(new Date("2026-12-05T00:30:00Z"))).toBe("2026-12-05");
  });

  it("takes a millisecond timestamp as well as a Date", () => {
    expect(utcDay(Date.parse("2026-12-04T12:00:00Z"))).toBe("2026-12-04");
  });
});
