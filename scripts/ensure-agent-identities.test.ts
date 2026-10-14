import { describe, expect, it } from "vitest";
import { accessForRole } from "./ensure-agent-identities.ts";

describe("accessForRole", () => {
  it("defaults to group maintainer", () => {
    expect(accessForRole("developer")).toEqual({ group: 40, projects: {} });
  });
  it("gives steward read-all and targeted writes", () => {
    expect(accessForRole("steward")).toEqual({
      group: 20,
      projects: { "slopkit/agency": 40, "slopkit/kit-memory": 40 },
    });
  });
  it("gives the operator group owner and no project entries", () => {
    expect(accessForRole("operator")).toEqual({ group: 50, projects: {} });
  });
  it("leaves guardian on the maintainer default", () => {
    expect(accessForRole("guardian")).toEqual({ group: 40, projects: {} });
  });
});
