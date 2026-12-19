import { describe, expect, it } from "vitest";
import { forgeFromEnv, forgeKindFromEnv } from "./from-env.ts";
import { GitHubForge } from "./github.ts";

describe("forgeFromEnv", () => {
  it("is GitLab unless KIT_FORGE says github", () => {
    expect(forgeKindFromEnv({})).toBe("gitlab");
    expect(forgeKindFromEnv({ KIT_FORGE: "GitHub" })).toBe("github");
    expect(forgeFromEnv("12", { GITLAB_TOKEN: "t" }).kind).toBe("gitlab");
  });

  it("builds a GitHub forge for owner/repo", () => {
    const forge = forgeFromEnv("", {
      KIT_FORGE: "github",
      GITHUB_REPOSITORY: "acme/app",
      GITHUB_TOKEN: "t",
      GITHUB_API_URL: "https://ghe.example/api/v3",
    });
    expect(forge).toBeInstanceOf(GitHubForge);
    expect((forge as GitHubForge).repo).toBe("acme/app");
    expect((forge as GitHubForge).call.apiUrl).toBe("https://ghe.example/api/v3");
  });

  it("refuses a GitHub forge without a repository", () => {
    expect(() => forgeFromEnv("", { KIT_FORGE: "github" })).toThrow(/owner\/repo/);
  });
});
