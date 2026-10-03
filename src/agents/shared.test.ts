import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { agentInstructions, stewardInitialDataSchema } from "./shared.ts";

describe("stewardInitialDataSchema", () => {
  it("accepts a daily event", () => {
    const parsed = v.parse(stewardInitialDataSchema, {
      projectId: "1", role: "steward", date: "2026-10-03", mode: "daily",
    });
    expect(parsed.mode).toBe("daily");
  });
  it("accepts a mention event with MR context", () => {
    const parsed = v.parse(stewardInitialDataSchema, {
      projectId: "1", role: "steward", date: "2026-10-03", mode: "mention",
      mentionProjectId: "99", mentionProjectPath: "slopkit/child",
      mrIid: 7, mrId: 900, noteId: 12, author: "alice",
    });
    expect(parsed.mrIid).toBe(7);
    expect(parsed.mentionProjectId).toBe("99");
    expect(parsed.mentionProjectPath).toBe("slopkit/child");
  });
});

describe("agentInstructions glab policy", () => {
  it("gives the steward a read/reply carve-out", () => {
    const text = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "steward",
    });
    expect(text).toContain(
      "You MAY use `glab` for reads and to reply on MRs (`glab mr note`)",
    );
    expect(text).not.toContain("Do not run unrestricted");
  });

  it("keeps the mounted-tools-only rule for the MR roles", () => {
    const text = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "developer",
    });
    expect(text).toContain("Do not run unrestricted");
    expect(text).not.toContain("You MAY use `glab` for reads");
  });
});
