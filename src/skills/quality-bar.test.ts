import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("quality-bar skill", () => {
  const skill = readFileSync("src/skills/quality-bar/SKILL.md", "utf8");
  const developer = readFileSync("src/agents/developer.ts", "utf8");

  it("is mounted on the developer so it stays in the session context", () => {
    expect(developer).toContain(
      'import qualityBar from "../skills/quality-bar/SKILL.md"',
    );
    expect(developer).toContain("useSkill(qualityBar)");
  });

  it("names tdd and domain-modeling instead of restating them", () => {
    expect(skill).toContain("Behavior, not implementation");
    expect(skill).toContain("ubiquitous language");
  });

  it("settles conflicts in favour of Ousterhout", () => {
    expect(skill).toContain("Ousterhout");
    expect(skill).toContain("*Clean Code*");
    expect(skill.indexOf("Ousterhout")).toBeLessThan(skill.indexOf("*Clean Code*"));
  });
});
