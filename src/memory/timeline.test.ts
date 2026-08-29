import { describe, expect, it } from "vitest";
import { formatTimelineEntry } from "./timeline.ts";

describe("formatTimelineEntry", () => {
  it("matches the design example shape", () => {
    const line = formatTimelineEntry({
      date: "2026-08-29",
      repo: "dev-agency/foo",
      mrIid: 12,
      mrUrl: "https://gitlab.example/dev-agency/foo/-/merge_requests/12",
      commitSha: "a1b2c3d",
      commitSubject: "Implement auth middleware",
      what: "ready → ready-for-review; pushed 2 commits; job success",
    });
    expect(line).toContain("**2026-08-29**");
    expect(line).toContain("`dev-agency/foo`");
    expect(line).toContain("!12");
    expect(line).toContain("`a1b2c3d`");
    expect(line).toContain("Implement auth middleware");
    expect(line).toContain("what: ready → ready-for-review");
  });
});
