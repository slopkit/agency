import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("planning skill and planner instruction", () => {
  const skill = readFileSync("src/skills/planning/SKILL.md", "utf8");
  const planner = readFileSync("src/agents/planner.ts", "utf8");

  it("names the task or epic plan as the owner of a retyped MR link", () => {
    expect(skill).toContain("the task or epic plan owns the merge request link");
    expect(planner).toContain("the task or epic plan owns the merge request link");
    expect(skill).toContain(".slopkit/plans/epics/<spec slug>/plan.md");
    expect(planner).toContain(".slopkit/plans/epics/<spec slug>/plan.md");
    expect(skill).toContain("drop it from the spec brief");
    expect(planner).toContain("drop it from the spec brief");
    expect(skill).toContain("never claim a merge request another mirror file");
    expect(planner).toContain("never claim a merge request another mirror file");
  });

  it("tells the planner to fill blocked_by from the epic's Blocked by cell", () => {
    for (const text of [skill, planner]) {
      const flat = text.replace(/\s+/g, " ");
      expect(flat).toContain("blocked_by");
      expect(flat).toContain("Blocked by");
      expect(flat).toContain("same project");
      expect(flat).toContain(
        "no order or a named blocking task has no merge request",
      );
    }
  });
});
