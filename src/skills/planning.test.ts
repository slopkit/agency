import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("planning skill and planner instruction", () => {
  const skill = readFileSync("src/skills/planning/SKILL.md", "utf8");
  const planner = readFileSync("src/agents/planner.ts", "utf8");

  it("names the task plan as the owner of a retyped MR link", () => {
    expect(skill).toContain("task plan owns the merge request link");
    expect(planner).toContain("task plan owns the merge request link");
    expect(skill).toContain("drop it from the spec brief");
    expect(planner).toContain("drop it from the spec brief");
    expect(skill).toContain("never claim a merge request another mirror file");
    expect(planner).toContain("never claim a merge request another mirror file");
  });
});
