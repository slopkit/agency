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

  it("does not grant the operator project write access", () => {
    const roles = memberRoles().map((id) => id.role);
    expect(roles).not.toContain("operator");
    // The operator is group-scoped (M2 owns the Owner grant); every MR role is
    // still present, so this is a filter, not a dropped identity.
    expect(roles).toContain("guardian");
  });
});
