import { describe, expect, it } from "vitest";
import {
  formatMemoryDigest,
  lastTimelineEntries,
  trimDigestPage,
} from "./digest.ts";

describe("trimDigestPage", () => {
  it("returns short pages unchanged", () => {
    expect(trimDigestPage("hello")).toBe("hello");
  });

  it("truncates long pages with ellipsis marker", () => {
    const long = "x".repeat(3000);
    const out = trimDigestPage(long, 100);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out).toContain("…");
  });
});

describe("lastTimelineEntries", () => {
  it("returns last 5 non-empty lines", () => {
    const md = ["a", "b", "c", "d", "e", "f", "g"].join("\n");
    expect(lastTimelineEntries(md, 5)).toBe("c\nd\ne\nf\ng");
  });

  it("ignores trailing blank lines", () => {
    expect(lastTimelineEntries("one\n\n", 5)).toBe("one");
  });
});

describe("formatMemoryDigest", () => {
  it("builds a labeled instruction block", () => {
    const out = formatMemoryDigest({
      sharedIndex: "shared facts",
      roleIndex: "role facts",
      timeline: "- entry",
    });
    expect(out).toContain("## Memory digest");
    expect(out).toContain("shared facts");
    expect(out).toContain("role facts");
    expect(out).toContain("- entry");
  });

  it("returns empty string when all parts empty", () => {
    expect(
      formatMemoryDigest({ sharedIndex: "", roleIndex: "", timeline: "" }),
    ).toBe("");
  });
});
