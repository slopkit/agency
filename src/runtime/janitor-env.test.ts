import { describe, expect, it } from "vitest";
import { janitorCreateEnv } from "./janitor-env.ts";

describe("janitorCreateEnv", () => {
  it("maps the janitor PAT", () => {
    expect(
      janitorCreateEnv({ KIT_TOKEN_JANITOR: "pat" } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards an explicit GITLAB_HOST", () => {
    expect(
      janitorCreateEnv({
        KIT_TOKEN_JANITOR: "pat",
        GITLAB_HOST: "gitlab.example",
      } as NodeJS.ProcessEnv),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("ignores blank values", () => {
    expect(
      janitorCreateEnv({ KIT_TOKEN_JANITOR: "  " } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("decides the memory system for the surveyed project the relay names", () => {
    const relay = {
      KIT_TOKEN_JANITOR: "pat",
      KIT_MEMORY_LAYER_GROUPS: "slopkit",
      KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
    } as NodeJS.ProcessEnv;
    expect(janitorCreateEnv(relay, { projectPath: "slopkit/agency" })).toMatchObject({
      KIT_MEMORY_BACKEND: "layer",
      KIT_MEMORY_SYSTEM: "tiered",
    });
    expect(janitorCreateEnv(relay)).not.toHaveProperty("KIT_MEMORY_SYSTEM");
    // A daily lane runs in the project's own pipeline.
    expect(
      janitorCreateEnv({ ...relay, CI_PROJECT_PATH: "slopkit/agency" }),
    ).toMatchObject({ KIT_MEMORY_SYSTEM: "tiered" });
  });

  it("returns undefined when nothing is available", () => {
    expect(janitorCreateEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
  });

  it("forwards the memory group and commit SHA", () => {
    expect(
      janitorCreateEnv({
        KIT_TOKEN_JANITOR: "pat",
        CI_PROJECT_NAMESPACE: "slopkit",
        CI_COMMIT_SHA: "deadbeef",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      KIT_COMMIT_SHA: "deadbeef",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });
});
