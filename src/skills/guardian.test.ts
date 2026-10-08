import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("guardian skill", () => {
  const skill = readFileSync("src/skills/guardian/SKILL.md", "utf8");

  it("teaches the current protector layout and the legacy renames", () => {
    expect(skill).toContain(".protector/stack.nix");
    expect(skill).toContain("protector.stack.nix");
    expect(skill).toContain("protector.expect.nix");
  });

  it("tells the guardian to regenerate with protector sync on drift", () => {
    expect(skill).toContain("protector sync");
  });
});
