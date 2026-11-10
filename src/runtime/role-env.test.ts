import { describe, expect, it } from "vitest";
import { roleCreateEnv } from "./role-env.ts";

const env = (values: Record<string, string | undefined>) =>
  values as NodeJS.ProcessEnv;

describe("roleCreateEnv", () => {
  it("maps the role token and defaults the host", () => {
    expect(roleCreateEnv({ token: "pat", env: env({}) })).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("trims the token and an explicit host", () => {
    expect(
      roleCreateEnv({
        token: " pat ",
        env: env({ GITLAB_HOST: " gitlab.example " }),
      }),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("derives the memory group by the shared rule", () => {
    expect(
      roleCreateEnv({ token: "pat", env: env({ KIT_MEMORY_GROUP: "a" }) }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "a" });
    expect(
      roleCreateEnv({ token: "pat", env: env({ CI_PROJECT_NAMESPACE: "b" }) }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "b" });
    expect(
      roleCreateEnv({ token: "pat", env: env({ CI_PROJECT_PATH: "c/d" }) }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "c" });
  });

  it("applies trimmed extras last", () => {
    expect(
      roleCreateEnv({
        token: "pat",
        env: env({}),
        extra: { KIT_COMMIT_SHA: " sha ", BRAVE_API_KEY: "" },
      }),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_COMMIT_SHA: "sha",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("lets an extra win over a managed name", () => {
    expect(
      roleCreateEnv({
        token: "pat",
        env: env({}),
        extra: { GITLAB_HOST: "gitlab.example" },
      }),
    ).toMatchObject({ GITLAB_HOST: "gitlab.example" });
  });

  it("returns undefined when the token and memory group are absent", () => {
    expect(
      roleCreateEnv({
        token: "  ",
        env: env({ GITLAB_HOST: "gitlab.example" }),
        extra: { KIT_COMMIT_SHA: "sha" },
      }),
    ).toBeUndefined();
  });
});
