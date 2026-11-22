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

  it("covers a red pipeline without pretending it can push", () => {
    // The relay wakes the guardian on a failed pipeline, not just at
    // deploy-approved, and its ACL has no branch write. Its one status edge
    // runs from deploy-approved, so the advice has to be scoped to it.
    expect(skill).toContain("pipeline is red");
    expect(skill).toContain("mr_ask_human");
    expect(skill).toContain("mr_comment");
  });
});
