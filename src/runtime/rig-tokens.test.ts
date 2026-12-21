import { describe, expect, it } from "vitest";
import {
  roleBagSecretNames,
  roleOfAgent,
  roleOfSessionName,
  roleRigToken,
  roleRigTokenVar,
  triggerAuthHeaders,
} from "./rig-tokens.ts";

const env = (values: Record<string, string | undefined>) =>
  values as NodeJS.ProcessEnv;

describe("rig child tokens", () => {
  it("reads one variable per role, trimmed", () => {
    expect(roleRigTokenVar("developer")).toBe("RIG_TOKEN_DEVELOPER");
    expect(roleRigToken("developer", env({ RIG_TOKEN_DEVELOPER: " jwt " }))).toBe("jwt");
    expect(roleRigToken("developer", env({ RIG_TOKEN_DEVELOPER: "  " }))).toBeUndefined();
    expect(roleRigToken("reviewer", env({ RIG_TOKEN_DEVELOPER: "jwt" }))).toBeUndefined();
  });

  it("names the role of an agent reference", () => {
    expect(roleOfAgent("repo.slopkit.dev/agency-developer:latest")).toBe("developer");
    expect(roleOfAgent("agency-operator")).toBe("operator");
    expect(roleOfAgent("agency-steward@sha256:abc")).toBe("steward");
    expect(roleOfAgent("agency-nobody")).toBeNull();
    expect(roleOfAgent("other")).toBeNull();
  });

  it("names the role of every session name shape", () => {
    expect(roleOfSessionName("agency-12-3-reviewer")).toBe("reviewer");
    expect(roleOfSessionName("agency-12-push-documenter")).toBe("documenter");
    expect(roleOfSessionName("agency-steward-2026-12-19")).toBe("steward");
    expect(roleOfSessionName("agency-operator-3-12")).toBe("operator");
    expect(roleOfSessionName("agency-guardian-12-2026-12-19")).toBe("guardian");
    expect(roleOfSessionName("agency-indexer-3-12")).toBe("indexer");
    expect(roleOfSessionName("something-else")).toBeNull();
  });

  it("puts GITHUB_TOKEN in the bag only on GitHub", () => {
    expect(roleBagSecretNames(env({}))).toEqual(["GITLAB_TOKEN"]);
    expect(roleBagSecretNames(env({ KIT_FORGE: "github" }))).toEqual([
      "GITLAB_TOKEN",
      "GITHUB_TOKEN",
    ]);
  });

  it("sends the role's token on a trigger, and nothing without one", () => {
    const e = env({ RIG_TOKEN_TESTER: "jwt-t" });
    expect(triggerAuthHeaders("agency-tester", e)).toEqual({
      authorization: "Bearer jwt-t",
    });
    expect(triggerAuthHeaders("agency-planner", e)).toEqual({});
    expect(triggerAuthHeaders("not-agency", e)).toEqual({});
  });
});
