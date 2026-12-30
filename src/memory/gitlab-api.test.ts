import { describe, expect, it, vi } from "vitest";
import {
  ensureMemoryProject,
  memoryConfigFromEnv,
  memoryFileLinks,
  memoryGitUser,
  memoryProjectFullPath,
} from "./gitlab-api.ts";

const cfg = {
  apiUrl: "https://gitlab.example/api/v4",
  token: "tok",
  groupPath: "dev-agency",
  projectPath: "kit-memory",
};

describe("memoryProjectFullPath", () => {
  it("joins group and project", () => {
    expect(memoryProjectFullPath(cfg)).toBe("dev-agency/kit-memory");
  });
});

describe("memoryConfigFromEnv", () => {
  it("targets the flat wiki for a tiered session's run timeline", () => {
    // appendRoleTimeline writes where memoryConfigFromEnv points.
    const c = memoryConfigFromEnv({
      GITLAB_TOKEN: "p",
      CI_PROJECT_PATH: "slopkit/agency",
      KIT_MEMORY_BACKEND: "layer",
      KIT_MEMORY_SYSTEM: "tiered",
      KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
    });
    expect(c).toMatchObject({ groupPath: "slopkit", projectPath: "kit-memory-flat-wiki" });
  });

  it("returns null without token", () => {
    expect(memoryConfigFromEnv({ CI_PROJECT_NAMESPACE: "dev-agency" })).toBeNull();
  });

  it("derives the group from CI_PROJECT_PATH when namespace is unset", () => {
    const c = memoryConfigFromEnv({
      GITLAB_TOKEN: "p",
      CI_PROJECT_PATH: "slopkit/child-app",
    });
    expect(c?.groupPath).toBe("slopkit");
    expect(c?.token).toBe("p");
  });

  it("targets the flat-wiki project on the layer backend", () => {
    const c = memoryConfigFromEnv({
      CI_PROJECT_NAMESPACE: "slopkit",
      GITLAB_TOKEN: "t",
      KIT_MEMORY_BACKEND: "layer",
    });
    expect(c?.projectPath).toBe("kit-memory-flat-wiki");
  });

  it("derives nested groups from CI_PROJECT_PATH", () => {
    const c = memoryConfigFromEnv({
      GITLAB_TOKEN: "p",
      CI_PROJECT_PATH: "slopkit/agency/demo",
    });
    expect(c?.groupPath).toBe("slopkit/agency");
  });

  it("prefers GITLAB_HOST over an inherited CI_API_V4_URL", () => {
    const c = memoryConfigFromEnv({
      GITLAB_TOKEN: "p",
      CI_PROJECT_NAMESPACE: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
      CI_API_V4_URL: "https://gitlab.com/api/v4",
    });
    expect(c?.apiUrl).toBe("https://gitlab.techtailors.net/api/v4");
  });

  it("prefers group token and kit overrides", () => {
    const c = memoryConfigFromEnv({
      GITLAB_GROUP_ACCESS_TOKEN: "g",
      GITLAB_TOKEN: "p",
      CI_PROJECT_NAMESPACE: "ns",
      KIT_MEMORY_GROUP: "dev-agency",
      KIT_MEMORY_PROJECT: "wiki",
      CI_API_V4_URL: "https://g.example/api/v4",
    });
    expect(c).toEqual({
      apiUrl: "https://g.example/api/v4",
      token: "g",
      groupPath: "dev-agency",
      projectPath: "wiki",
    });
  });
});

describe("ensureMemoryProject", () => {
  it("returns existing project without create", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).includes("/projects/")) {
        return new Response(
          JSON.stringify({
            id: 9,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo: "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 200 },
        );
      }
      return new Response("no", { status: 404 });
    });
    const p = await ensureMemoryProject(cfg, fetchFn as typeof fetch);
    expect(p.id).toBe(9);
    const posted = fetchFn.mock.calls.some((c) => {
      const args = c as unknown as [string, RequestInit?];
      return args[1]?.method === "POST";
    });
    expect(posted).toBe(false);
  });

  it("creates when missing", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (
        u.includes("/projects/") &&
        (!init || !init.method || init.method === "GET")
      ) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 3, path: "dev-agency", full_path: "dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });
    const p = await ensureMemoryProject(cfg, fetchFn as typeof fetch);
    expect(p.id).toBe(11);
  });

  it("creates nothing when the search only finds other groups", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 4, path: "dev-agency-old", full_path: "dev-agency-old" },
            { id: 5, path: "dev-agency", full_path: "somebody/dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ id: 11 }), { status: 201 });
      }
      return new Response("{}", { status: 404 });
    });
    await expect(ensureMemoryProject(cfg, fetchFn as typeof fetch)).rejects.toThrow(
      "Namespace dev-agency not found",
    );
    expect(fetchFn.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
});

describe("memory on GitHub", () => {
  const env = {
    KIT_FORGE: "github",
    GITHUB_TOKEN: "ghs_t",
    GITHUB_API_URL: "https://api.github.com/",
    KIT_MEMORY_GROUP: "acme",
    CI_PROJECT_PATH: "acme/app",
  };

  it("targets <org>/agency-memory with the GitHub token", () => {
    expect(memoryConfigFromEnv(env)).toEqual({
      forge: "github",
      apiUrl: "https://api.github.com",
      token: "ghs_t",
      groupPath: "acme",
      projectPath: "agency-memory",
    });
    expect(memoryGitUser({ forge: "github" })).toBe("x-access-token");
    expect(memoryGitUser({})).toBeUndefined();
  });

  it("has no config until the relay names the org", () => {
    // The repo's owner is not enough: its memory repo may not exist.
    expect(memoryConfigFromEnv({ ...env, KIT_MEMORY_GROUP: "" })).toBeNull();
  });

  it("reads the repo, and names the command that creates a missing one", async () => {
    const cfg = memoryConfigFromEnv(env)!;
    const found = vi.fn(() =>
      Promise.resolve(Response.json({
        id: 7,
        full_name: "acme/agency-memory",
        clone_url: "https://github.com/acme/agency-memory.git",
        default_branch: "main",
        html_url: "https://github.com/acme/agency-memory",
      }))
    ) as unknown as typeof fetch;
    const project = await ensureMemoryProject(cfg, found);
    expect(project).toMatchObject({
      httpUrlToRepo: "https://github.com/acme/agency-memory.git",
      forge: "github",
    });
    expect(memoryFileLinks(project, "abc123", "shared/index.md")).toEqual({
      fileUrl: "https://github.com/acme/agency-memory/blob/abc123/shared/index.md",
      commitUrl: "https://github.com/acme/agency-memory/commit/abc123",
    });
    const missing = (() => Promise.resolve(new Response("{}", { status: 404 }))) as typeof fetch;
    await expect(ensureMemoryProject(cfg, missing)).rejects.toThrow(
      "acme/agency-memory missing: create it with `npm run memory:init -- acme`",
    );
  });

  it("links GitLab files under /-/", () => {
    expect(memoryFileLinks({
      id: 1,
      pathWithNamespace: "g/kit-memory",
      httpUrlToRepo: "u",
      defaultBranch: "main",
      webUrl: "https://gl.example/g/kit-memory/",
    }, "abc", "a.md")).toEqual({
      fileUrl: "https://gl.example/g/kit-memory/-/blob/abc/a.md",
      commitUrl: "https://gl.example/g/kit-memory/-/commit/abc",
    });
  });
});
