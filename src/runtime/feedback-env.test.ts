import { describe, expect, it } from "vitest";
import {
  feedbackCreateEnv,
  feedbackEnabled,
  feedbackEnabledFor,
} from "./feedback-env.ts";

describe("feedbackCreateEnv", () => {
  const env = {
    KIT_FEEDBACK_PROJECTS: "slopkit/agency, slopkit/rig",
    MOB_API_KEY: " eyJ.key ",
  };

  it("forwards the key to a project that opted in", () => {
    expect(feedbackCreateEnv("slopkit/agency", env)).toEqual({
      MOB_API_KEY: "eyJ.key",
    });
    expect(feedbackCreateEnv("slopkit/rig", env)).toEqual({
      MOB_API_KEY: "eyJ.key",
    });
  });

  it("forwards nothing to a project that did not", () => {
    expect(feedbackCreateEnv("slopkit/ui", env)).toEqual({});
    expect(feedbackCreateEnv(undefined, env)).toEqual({});
    expect(feedbackCreateEnv("", env)).toEqual({});
  });

  it("forwards nothing without a key or a list", () => {
    expect(
      feedbackCreateEnv("slopkit/agency", { KIT_FEEDBACK_PROJECTS: "slopkit/agency" }),
    ).toEqual({});
    expect(feedbackCreateEnv("slopkit/agency", { MOB_API_KEY: "k" })).toEqual({});
  });

  it("forwards an overridden Mob origin", () => {
    expect(
      feedbackCreateEnv("slopkit/agency", { ...env, MOB_URL: "http://localhost:3000" }),
    ).toEqual({ MOB_API_KEY: "eyJ.key", MOB_URL: "http://localhost:3000" });
  });

  it("takes * as every project", () => {
    expect(feedbackEnabledFor("any/thing", "*")).toBe(true);
    expect(feedbackEnabledFor("slopkit/agency-x", "slopkit/agency")).toBe(false);
  });
});

describe("feedbackEnabled", () => {
  it("is on only with a key", () => {
    expect(feedbackEnabled({ MOB_API_KEY: "k" })).toBe(true);
    expect(feedbackEnabled({ MOB_API_KEY: "  " })).toBe(false);
    expect(feedbackEnabled({})).toBe(false);
  });
});
