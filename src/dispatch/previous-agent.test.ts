import { describe, expect, it } from "vitest";
import { roleFromKitUsername } from "./previous-agent.ts";

describe("roleFromKitUsername", () => {
  it("maps kit-* agent usernames to roles", () => {
    expect(roleFromKitUsername("kit-scaffolder")).toBe("scaffolder");
    expect(roleFromKitUsername("kit-planner")).toBe("planner");
    expect(roleFromKitUsername("kit-developer")).toBe("developer");
    expect(roleFromKitUsername("kit-reviewer")).toBe("reviewer");
    expect(roleFromKitUsername("kit-tester")).toBe("tester");
    expect(roleFromKitUsername("kit-documenter")).toBe("documenter");
  });

  it("maps the kit-steward username to the steward role", () => {
    expect(roleFromKitUsername("kit-steward")).toBe("steward");
    expect(roleFromKitUsername("Kit-Steward")).toBe("steward");
  });

  it("is case-insensitive on username", () => {
    expect(roleFromKitUsername("Kit-Developer")).toBe("developer");
  });

  it("returns null for humans, bots, and debugger", () => {
    expect(roleFromKitUsername("wsosnowski")).toBeNull();
    expect(roleFromKitUsername("group_158_bot_x")).toBeNull();
    expect(roleFromKitUsername("kit-debugger")).toBeNull();
    expect(roleFromKitUsername("")).toBeNull();
  });
});
