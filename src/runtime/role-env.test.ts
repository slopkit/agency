import { describe, expect, it } from "vitest";
import { roleCreateEnv } from "./role-env.ts";

const env = (values: Record<string, string | undefined>) =>
  values as NodeJS.ProcessEnv;

describe("roleCreateEnv", () => {
  it("maps the role token and defaults the host", () => {
    expect(
      roleCreateEnv({
        token: "pat",
        env: env({}),
        emptyAnswer: "group-and-host",
      }),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("trims the token and an explicit host", () => {
    expect(
      roleCreateEnv({
        token: " pat ",
        env: env({ GITLAB_HOST: " gitlab.example " }),
        emptyAnswer: "group-and-host",
      }),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("derives the memory group by the shared rule", () => {
    expect(
      roleCreateEnv({
        token: "pat",
        env: env({ KIT_MEMORY_GROUP: "a" }),
        emptyAnswer: "group-and-host",
      }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "a" });
    expect(
      roleCreateEnv({
        token: "pat",
        env: env({ CI_PROJECT_NAMESPACE: "b" }),
        emptyAnswer: "group-and-host",
      }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "b" });
    expect(
      roleCreateEnv({
        token: "pat",
        env: env({ CI_PROJECT_PATH: "c/d" }),
        emptyAnswer: "group-and-host",
      }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "c" });
  });

  it("applies trimmed extras last", () => {
    expect(
      roleCreateEnv({
        token: "pat",
        env: env({}),
        extra: { KIT_COMMIT_SHA: " sha ", BRAVE_API_KEY: "" },
        emptyAnswer: "group-and-host",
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
        emptyAnswer: "group-and-host",
      }),
    ).toMatchObject({ GITLAB_HOST: "gitlab.example" });
  });

  it("returns undefined when the token and memory group are absent", () => {
    expect(
      roleCreateEnv({
        token: "  ",
        env: env({ GITLAB_HOST: "gitlab.example" }),
        extra: { KIT_COMMIT_SHA: "sha" },
        emptyAnswer: "group-and-host",
      }),
    ).toBeUndefined();
  });

  // Both empty answers, against the same env: a resolvable memory group and no
  // PAT. A builder that guessed the answer from what it was handed would give
  // these two calls one result.
  describe("with a memory group and no role PAT", () => {
    const groupOnly = env({ KIT_MEMORY_GROUP: "slopkit" });

    it("forwards the group and the host for a daily lane", () => {
      expect(
        roleCreateEnv({
          token: "  ",
          env: groupOnly,
          emptyAnswer: "group-and-host",
        }),
      ).toEqual({
        KIT_MEMORY_GROUP: "slopkit",
        GITLAB_HOST: "gitlab.techtailors.net",
      });
    });

    it("omits the env for the relay's trigger path", () => {
      expect(
        roleCreateEnv({
          token: "  ",
          env: groupOnly,
          emptyAnswer: "omit-env",
        }),
      ).toBeUndefined();
    });
  });

  describe("the relay's trigger answer", () => {
    it("maps the role PAT and defaults the host", () => {
      expect(
        roleCreateEnv({
          token: "doc-pat",
          env: env({}),
          emptyAnswer: "omit-env",
        }),
      ).toEqual({
        GITLAB_TOKEN: "doc-pat",
        GITLAB_HOST: "gitlab.techtailors.net",
      });
    });

    it("forwards the agency host and the memory group", () => {
      expect(
        roleCreateEnv({
          token: "pat",
          env: env({
            GITLAB_HOST: "gitlab.example",
            KIT_MEMORY_GROUP: "slopkit",
          }),
          emptyAnswer: "omit-env",
        }),
      ).toEqual({
        GITLAB_TOKEN: "pat",
        GITLAB_HOST: "gitlab.example",
        KIT_MEMORY_GROUP: "slopkit",
      });
    });

    it("omits the env when the PAT is blank", () => {
      expect(
        roleCreateEnv({
          token: "  ",
          env: env({ CI_PROJECT_NAMESPACE: "slopkit" }),
          emptyAnswer: "omit-env",
        }),
      ).toBeUndefined();
    });
  });

  describe("quickpage forwards", () => {
    it("forwards the push token and a site override to any role", () => {
      expect(
        roleCreateEnv({
          token: "pat",
          env: env({
            GAWK_PUSH_TOKEN: " push ",
            QUICKPAGE_URL: "https://quickpage.example",
          }),
          emptyAnswer: "omit-env",
        }),
      ).toEqual({
        GITLAB_TOKEN: "pat",
        GITLAB_HOST: "gitlab.techtailors.net",
        GAWK_PUSH_TOKEN: "push",
        QUICKPAGE_URL: "https://quickpage.example",
      });
    });

    it("sends nothing for a blank token", () => {
      expect(
        roleCreateEnv({
          token: "pat",
          env: env({ GAWK_PUSH_TOKEN: "  " }),
          emptyAnswer: "omit-env",
        }),
      ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.techtailors.net" });
    });

    it("still sends no env at all for a role with no PAT", () => {
      expect(
        roleCreateEnv({
          token: "",
          env: env({ GAWK_PUSH_TOKEN: "push" }),
          emptyAnswer: "omit-env",
        }),
      ).toBeUndefined();
    });
  });

  it("names the layer backend for a group on the flag, and nothing otherwise", () => {
    const on = roleCreateEnv({
      token: "pat",
      env: env({ KIT_MEMORY_LAYER_GROUPS: "slopkit" }),
      emptyAnswer: "omit-env",
    });
    expect(on).toMatchObject({ GITLAB_TOKEN: "pat", KIT_MEMORY_BACKEND: "layer" });
    const off = roleCreateEnv({
      token: "pat",
      env: env({ KIT_MEMORY_GROUP: "team", KIT_MEMORY_LAYER_GROUPS: "slopkit" }),
      emptyAnswer: "omit-env",
    });
    expect(off).not.toHaveProperty("KIT_MEMORY_BACKEND");
    expect(
      roleCreateEnv({
        env: env({ KIT_MEMORY_LAYER_GROUPS: "*" }),
        emptyAnswer: "omit-env",
      }),
    ).toBeUndefined();
  });

  it("sends nothing for a lane with no token and no group even when the flag is set", () => {
    expect(
      roleCreateEnv({
        env: env({ KIT_MEMORY_LAYER_GROUPS: "*" }),
        emptyAnswer: "group-and-host",
      }),
    ).toBeUndefined();
  });
});
