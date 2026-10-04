import { describe, expect, it } from "vitest";
import { ALL_AGENT_ROLES } from "./gitlab/labels.ts";
import { AGENT_IDENTITIES } from "./agents/identities.ts";
import { ALL_KIT_ROLES, isAgentRole, isKitRole } from "./roles.ts";

describe("roles", () => {
  it("steward is dispatchable but not an MR AgentRole", () => {
    expect(ALL_KIT_ROLES).toContain("steward");
    expect(ALL_AGENT_ROLES).not.toContain("steward");
    expect(isKitRole("steward")).toBe(true);
    expect(isAgentRole("steward")).toBe(false);
  });

  it("has a kit-steward identity", () => {
    const id = AGENT_IDENTITIES.find((i) => i.role === "steward");
    expect(id?.username).toBe("kit-steward");
    expect(id?.tokenVar).toBe("KIT_TOKEN_STEWARD");
    expect(id?.avatarPath.endsWith("/alfred.png")).toBe(true);
  });

  it("guardian is an MR AgentRole (unlike steward)", () => {
    expect(ALL_AGENT_ROLES).toContain("guardian");
    expect(isAgentRole("guardian")).toBe(true);
    expect(AGENT_IDENTITIES.find((i) => i.role === "guardian")?.username).toBe(
      "kit-guardian",
    );
  });
});
