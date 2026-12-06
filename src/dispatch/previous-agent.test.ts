import { describe, expect, it } from "vitest";
import { roleFromAgentUsername } from "./previous-agent.ts";

describe("roleFromAgentUsername", () => {
  it("maps bot-* agent usernames to roles", () => {
    expect(roleFromAgentUsername("bot-scaffolder")).toBe("scaffolder");
    expect(roleFromAgentUsername("bot-planner")).toBe("planner");
    expect(roleFromAgentUsername("bot-developer")).toBe("developer");
    expect(roleFromAgentUsername("bot-reviewer")).toBe("reviewer");
    expect(roleFromAgentUsername("bot-tester")).toBe("tester");
    expect(roleFromAgentUsername("bot-documenter")).toBe("documenter");
  });

  it("maps the bot-steward username to the steward role", () => {
    expect(roleFromAgentUsername("bot-steward")).toBe("steward");
    expect(roleFromAgentUsername("Bot-Steward")).toBe("steward");
  });

  it("is case-insensitive on username", () => {
    expect(roleFromAgentUsername("Bot-Developer")).toBe("developer");
  });

  it("returns null for humans, bots, and debugger", () => {
    expect(roleFromAgentUsername("wsosnowski")).toBeNull();
    expect(roleFromAgentUsername("group_158_bot_x")).toBeNull();
    expect(roleFromAgentUsername("bot-debugger")).toBeNull();
    expect(roleFromAgentUsername("")).toBeNull();
  });
});
