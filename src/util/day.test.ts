import { describe, expect, it } from "vitest";
import { ageInHours, utcDay } from "./day.ts";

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

describe("ageInHours", () => {
  const now = new Date("2026-12-04T12:00:00Z");

  it("rounds down to whole hours", () => {
    expect(ageInHours("2026-12-04T11:59:59Z", now)).toBe(0);
    expect(ageInHours("2026-12-04T10:00:00Z", now)).toBe(2);
  });

  it("clamps clock skew to zero", () => {
    expect(ageInHours("2026-12-04T12:05:00Z", now)).toBe(0);
  });

  it("answers zero for a missing or unreadable timestamp", () => {
    expect(ageInHours(null, now)).toBe(0);
    expect(ageInHours("not a date", now)).toBe(0);
  });
});
