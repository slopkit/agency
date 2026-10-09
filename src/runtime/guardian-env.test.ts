import { describe, expect, it } from "vitest";
import { guardianCreateEnv } from "./guardian-env.ts";

describe("guardianCreateEnv", () => {
  it("maps the guardian PAT", () => {
    expect(
      guardianCreateEnv({ KIT_TOKEN_GUARDIAN: "pat" } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards an explicit GITLAB_HOST", () => {
    expect(
      guardianCreateEnv({
        KIT_TOKEN_GUARDIAN: "pat",
        GITLAB_HOST: "gitlab.example",
      } as NodeJS.ProcessEnv),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("ignores blank values", () => {
    expect(
      guardianCreateEnv({ KIT_TOKEN_GUARDIAN: "  " } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("returns undefined when nothing is available", () => {
    expect(guardianCreateEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
  });

  it("forwards the memory group from KIT_MEMORY_GROUP or CI_PROJECT_NAMESPACE", () => {
    expect(
      guardianCreateEnv({
        KIT_TOKEN_GUARDIAN: "pat",
        KIT_MEMORY_GROUP: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
    expect(
      guardianCreateEnv({
        KIT_TOKEN_GUARDIAN: "pat",
        CI_PROJECT_NAMESPACE: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards the commit SHA so mr_comment can fall back to a commit comment", () => {
    expect(
      guardianCreateEnv({
        KIT_TOKEN_GUARDIAN: "pat",
        CI_COMMIT_SHA: "deadbeef",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_COMMIT_SHA: "deadbeef",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });
});
