import { describe, expect, it } from "vitest";
import { memberRoles } from "./ensure-agent-members.ts";

describe("memberRoles", () => {
  it("adds the MR roles to the current project", () => {
    const roles = memberRoles().map((id) => id.role);
    expect(roles).toContain("developer");
    expect(roles).toContain("scaffolder");
    expect(roles).toContain("documenter");
  });

  it("does not grant the steward project write access", () => {
    const roles = memberRoles().map((id) => id.role);
    expect(roles).not.toContain("steward");
    expect(roles).not.toContain("debugger");
  });
});
