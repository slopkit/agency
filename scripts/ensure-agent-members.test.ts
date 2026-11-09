import { describe, expect, it } from "vitest";
import {
  memberGrants,
  memberRoles,
  OWNER,
} from "./ensure-agent-members.ts";
import {
  AGENT_IDENTITIES,
  type AgentIdentity,
  identityForRole,
} from "../src/agents/identities.ts";

const OPERATOR = identityForRole("operator")!;
const DEVELOPER = identityForRole("developer")!;
const STEWARD = identityForRole("steward")!;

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

describe("memberGrants", () => {
  it("grants the eight MR roles Maintainer and the operator Owner", () => {
    const grants = memberGrants();
    const byRole = Object.fromEntries(
      grants.map((g) => [g.identity.role, g.accessLevel]),
    );
    expect(byRole.developer).toBe(40);
    expect(byRole.scaffolder).toBe(40);
    expect(byRole.guardian).toBe(40);
    expect(byRole.janitor).toBe(40);
    expect(byRole.operator).toBe(OWNER);
    expect(Object.keys(byRole)).toHaveLength(9);
  });

  it("leaves the steward out of the project grants", () => {
    const roles = memberGrants().map((g) => g.identity.role);
    expect(roles).not.toContain("steward");
    expect(roles).not.toContain("debugger");
  });

  it("skips the operator cleanly when its identity is absent", () => {
    const withoutOperator: AgentIdentity[] = AGENT_IDENTITIES
      .filter((id) => id.role !== "operator");
    const grants = memberGrants(withoutOperator);
    expect(grants.map((g) => g.identity.role)).not.toContain("operator");
    expect(grants.every((g) => g.accessLevel === 40)).toBe(true);
  });

  it("does not let a stub list leak other non-MR roles in", () => {
    const grants = memberGrants([DEVELOPER, STEWARD, OPERATOR]);
    expect(grants).toEqual([
      { identity: DEVELOPER, accessLevel: 40 },
      { identity: OPERATOR, accessLevel: OWNER },
    ]);
  });
});
