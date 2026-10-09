import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
  agentInstructions,
  guardianInitialDataSchema,
  kitAgentInitialDataSchema,
  stewardInitialDataSchema,
} from "./shared.ts";

describe("kitAgentInitialDataSchema", () => {
  it("keeps the project path and namespace the timeline writer reads", () => {
    // The runtime stores `v.safeParse(schema, triggerContext).output` as the
    // instance creation data, which is what `useInitialData()` returns, and
    // `v.object` drops undeclared keys — the trigger context carries both.
    const parsed = v.parse(kitAgentInitialDataSchema, {
      projectId: "102",
      mrIid: 23,
      role: "developer",
      projectPath: "slopkit/agency",
      namespace: "slopkit",
      message: "MR !23 kit/status labels updated",
    });

    expect(parsed?.projectPath).toBe("slopkit/agency");
    expect(parsed?.namespace).toBe("slopkit");
  });
});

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

describe("guardianInitialDataSchema", () => {
  it("accepts a daily event", () => {
    const p = v.parse(guardianInitialDataSchema, { projectId: "12", role: "guardian", date: "2026-10-04", mode: "daily" });
    expect(p.mode).toBe("daily");
  });
  it("accepts a merge event with mr context", () => {
    const p = v.parse(guardianInitialDataSchema, { projectId: "12", role: "guardian", mrIid: 9 });
    expect(p.mrIid).toBe(9);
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
