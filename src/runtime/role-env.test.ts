import { describe, expect, it } from "vitest";
import { documenterCreateEnv } from "./documenter-env.ts";
import { guardianCreateEnv } from "./guardian-env.ts";
import { indexerCreateEnv } from "./indexer-env.ts";
import { assertRoleToken, roleCreateEnv, roleToken } from "./role-env.ts";
import { stewardCreateEnv } from "./steward-env.ts";

const env = (values: Record<string, string | undefined>) =>
  values as NodeJS.ProcessEnv;

describe("roleCreateEnv", () => {
  it("forwards no PAT for a role whose child token's bag holds it", () => {
    const out = roleCreateEnv({
      role: "developer",
      token: "pat",
      env: env({ RIG_TOKEN_DEVELOPER: "jwt", KIT_MEMORY_GROUP: "g" }),
      emptyAnswer: "omit-env",
    });
    expect(out).toMatchObject({ KIT_MEMORY_GROUP: "g", GITLAB_HOST: "gitlab.techtailors.net" });
    expect(out).not.toHaveProperty("GITLAB_TOKEN");
    expect(
      roleCreateEnv({
        role: "developer",
        token: "pat",
        env: env({ RIG_TOKEN_DEVELOPER: "jwt", KIT_FORGE: "github", GITHUB_REPOSITORY: "a/b" }),
        emptyAnswer: "omit-env",
      }),
    ).not.toHaveProperty("GITHUB_TOKEN");
  });

  it("forwards the PAT when the child token's bag is empty (a hosted tenant)", () => {
    const out = roleCreateEnv({
      role: "developer",
      token: "app-token",
      env: env({
        RIG_TOKEN_DEVELOPER: "jwt",
        KIT_RIG_TOKEN_BAG: "none",
        KIT_FORGE: "github",
        GITHUB_REPOSITORY: "a/b",
      }),
      emptyAnswer: "omit-env",
    });
    expect(out).toMatchObject({ GITLAB_TOKEN: "app-token", GITHUB_TOKEN: "app-token" });
  });

  it("builds the env for a bagged role with no PAT of its own here", () => {
    // `omit-env` means "no credential, no session env"; the bag is the credential.
    expect(
      roleCreateEnv({
        role: "reviewer",
        env: env({ RIG_TOKEN_REVIEWER: "jwt" }),
        emptyAnswer: "omit-env",
      }),
    ).toEqual({ GITLAB_HOST: "gitlab.techtailors.net" });
    // Another role's child token changes nothing for this one.
    expect(
      roleCreateEnv({
        role: "planner",
        env: env({ RIG_TOKEN_REVIEWER: "jwt" }),
        emptyAnswer: "omit-env",
      }),
    ).toBeUndefined();
  });

  it("maps the role token and defaults the host", () => {
    expect(
      roleCreateEnv({
        role: "developer",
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
        role: "developer",
        token: " pat ",
        env: env({ GITLAB_HOST: " gitlab.example " }),
        emptyAnswer: "group-and-host",
      }),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("derives the memory group by the shared rule", () => {
    expect(
      roleCreateEnv({
        role: "developer",
        token: "pat",
        env: env({ KIT_MEMORY_GROUP: "a" }),
        emptyAnswer: "group-and-host",
      }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "a" });
    expect(
      roleCreateEnv({
        role: "developer",
        token: "pat",
        env: env({ CI_PROJECT_NAMESPACE: "b" }),
        emptyAnswer: "group-and-host",
      }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "b" });
    expect(
      roleCreateEnv({
        role: "developer",
        token: "pat",
        env: env({ CI_PROJECT_PATH: "c/d" }),
        emptyAnswer: "group-and-host",
      }),
    ).toMatchObject({ KIT_MEMORY_GROUP: "c" });
  });

  it("applies trimmed extras last", () => {
    expect(
      roleCreateEnv({
        role: "developer",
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
        role: "developer",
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
        role: "developer",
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
          role: "developer",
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
          role: "developer",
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
          role: "developer",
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
          role: "developer",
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
          role: "developer",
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
          role: "developer",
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
          role: "developer",
          token: "pat",
          env: env({ GAWK_PUSH_TOKEN: "  " }),
          emptyAnswer: "omit-env",
        }),
      ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.techtailors.net" });
    });

    it("still sends no env at all for a role with no PAT", () => {
      expect(
        roleCreateEnv({
          role: "developer",
          token: "",
          env: env({ GAWK_PUSH_TOKEN: "push" }),
          emptyAnswer: "omit-env",
        }),
      ).toBeUndefined();
    });
  });

  describe("slopkit feedback forwards", () => {
    const opted = { KIT_FEEDBACK_PROJECTS: "slopkit/agency", MOB_API_KEY: "mob" };

    it("forwards the Mob key to a session of an opted-in project", () => {
      expect(
        roleCreateEnv({
          role: "developer",
          projectPath: "slopkit/agency",
          token: "pat",
          env: env(opted),
          emptyAnswer: "omit-env",
        }),
      ).toEqual({
        GITLAB_TOKEN: "pat",
        GITLAB_HOST: "gitlab.techtailors.net",
        MOB_API_KEY: "mob",
      });
    });

    it("reads a daily lane's project from CI_PROJECT_PATH", () => {
      expect(
        roleCreateEnv({
          role: "steward",
          token: "pat",
          env: env({ ...opted, CI_PROJECT_PATH: "slopkit/agency" }),
          emptyAnswer: "group-and-host",
        })?.MOB_API_KEY,
      ).toBe("mob");
    });

    it("forwards nothing to a project that did not opt in", () => {
      const out = roleCreateEnv({
        role: "developer",
        projectPath: "slopkit/ui",
        token: "pat",
        env: env(opted),
        emptyAnswer: "omit-env",
      });
      expect(out).not.toHaveProperty("MOB_API_KEY");
    });
  });

  it("names the layer backend for a group on the flag, and nothing otherwise", () => {
    const on = roleCreateEnv({
      role: "developer",
      token: "pat",
      env: env({ KIT_MEMORY_LAYER_GROUPS: "slopkit" }),
      emptyAnswer: "omit-env",
    });
    expect(on).toMatchObject({ GITLAB_TOKEN: "pat", KIT_MEMORY_BACKEND: "layer" });
    const off = roleCreateEnv({
      role: "developer",
      token: "pat",
      env: env({ KIT_MEMORY_GROUP: "team", KIT_MEMORY_LAYER_GROUPS: "slopkit" }),
      emptyAnswer: "omit-env",
    });
    expect(off).not.toHaveProperty("KIT_MEMORY_BACKEND");
    expect(
      roleCreateEnv({
        role: "developer",
        env: env({ KIT_MEMORY_LAYER_GROUPS: "*" }),
        emptyAnswer: "omit-env",
      }),
    ).toBeUndefined();
  });

  describe("on a tiered project", () => {
    const lane = env({
      CI_PROJECT_PATH: "slopkit/agency",
      KIT_MEMORY_LAYER_GROUPS: "slopkit",
      KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
    });

    it("names the tiered system for the daily lane's own project", () => {
      expect(
        roleCreateEnv({ role: "guardian", token: "pat", env: lane, emptyAnswer: "group-and-host" }),
      ).toMatchObject({ KIT_MEMORY_BACKEND: "layer", KIT_MEMORY_SYSTEM: "tiered" });
      expect(guardianCreateEnv(lane)).toMatchObject({ KIT_MEMORY_SYSTEM: "tiered" });
      expect(documenterCreateEnv(lane)).toMatchObject({ KIT_MEMORY_SYSTEM: "tiered" });
    });

    it("decides for the named project over the creator's", () => {
      const relay = env({ ...lane, CI_PROJECT_PATH: undefined });
      expect(
        roleCreateEnv({
          role: "developer",
          projectPath: "slopkit/agency",
          token: "pat",
          env: relay,
          emptyAnswer: "omit-env",
        }),
      ).toMatchObject({ KIT_MEMORY_SYSTEM: "tiered" });
      expect(
        roleCreateEnv({ role: "developer", token: "pat", env: relay, emptyAnswer: "omit-env" }),
      ).not.toHaveProperty("KIT_MEMORY_SYSTEM");
    });

    it("keeps the steward and the indexer on the flat wiki", () => {
      const steward = stewardCreateEnv({ ...lane, KIT_TOKEN_STEWARD: "pat" });
      expect(steward).toMatchObject({ KIT_MEMORY_BACKEND: "layer" });
      expect(steward).not.toHaveProperty("KIT_MEMORY_SYSTEM");
      const indexer = indexerCreateEnv({ ...lane, KIT_TOKEN_INDEXER: "pat" });
      expect(indexer).toMatchObject({ KIT_MEMORY_BACKEND: "layer" });
      expect(indexer).not.toHaveProperty("KIT_MEMORY_SYSTEM");
    });
  });

  it("sends nothing for a lane with no token and no group even when the flag is set", () => {
    expect(
      roleCreateEnv({
        role: "developer",
        env: env({ KIT_MEMORY_LAYER_GROUPS: "*" }),
        emptyAnswer: "group-and-host",
      }),
    ).toBeUndefined();
  });
});

describe("roleToken", () => {
  it("reads KIT_TOKEN_<ROLE> trimmed, empty when unset", () => {
    expect(roleToken(env({ KIT_TOKEN_JANITOR: " pat " }), "janitor")).toBe("pat");
    expect(roleToken(env({}), "janitor")).toBe("");
  });

  it("assertRoleToken names the missing variable and the bootstrap job", () => {
    expect(() => assertRoleToken("janitor", env({}))).toThrow(
      "KIT_TOKEN_JANITOR is not set; run kit:ensure-identities on the default branch first",
    );
    expect(() => assertRoleToken("janitor", env({ KIT_TOKEN_JANITOR: "pat" }))).not.toThrow();
  });
});
