import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listGroupProjects,
  refreshHooks,
  selectEnrollableProjects,
  type EnrollableProject,
} from "./reconcile-project-hooks.ts";

const project = (
  id: number,
  path: string,
  archived = false,
): EnrollableProject => ({ id, name: path.split("/").pop()!, path_with_namespace: path, archived });

describe("selectEnrollableProjects", () => {
  it("keeps real group projects and skips test throwaways and kit-memory", () => {
    const selected = selectEnrollableProjects([
      project(1, "slopkit/agency"),
      project(2, "slopkit/agency-website"),
      project(3, "slopkit/dev-agency/test-abc123"),
      project(4, "slopkit/kit-memory"),
      project(5, "slopkit/old", true),
    ]);
    expect(selected.map((p) => p.path_with_namespace)).toEqual([
      "slopkit/agency",
      "slopkit/agency-website",
    ]);
  });

  it("honours a custom test namespace", () => {
    const selected = selectEnrollableProjects(
      [project(1, "slopkit/agency"), project(2, "other/sandbox/test-x")],
      { testNamespace: "other/sandbox" },
    );
    expect(selected.map((p) => p.id)).toEqual([1]);
  });

  it("excludes test projects when given the bare namespace name", () => {
    // `session-opener.ts` resolves the test namespace as `dev-agency`.
    const selected = selectEnrollableProjects(
      [project(1, "slopkit/agency"), project(2, "slopkit/dev-agency/test-x")],
      { testNamespace: "dev-agency" },
    );
    expect(selected.map((p) => p.id)).toEqual([1]);
  });
});

describe("refreshHooks", () => {
  const projects = [
    project(1, "slopkit/agency"),
    project(2, "slopkit/agency-website"),
    project(3, "slopkit/other"),
  ];

  it("refreshes every project and reports no failures", async () => {
    const refresh = vi.fn(async () => undefined);
    const { updated, failed } = await refreshHooks(projects, refresh, () => {});
    expect(updated).toBe(3);
    expect(failed).toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("keeps going after a failure and reports it for a non-zero exit", async () => {
    const refresh = vi.fn(async (p: EnrollableProject) => {
      if (p.id === 2) throw new Error("update hook: 403");
    });
    const { updated, failed } = await refreshHooks(projects, refresh, () => {});
    expect(updated).toBe(2);
    expect(failed.map((p) => p.id)).toEqual([2]);
    // The third project was still attempted after the failure.
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});

describe("listGroupProjects", () => {
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  // `href.includes("page=1")` would also match `per_page=100`; read the parameter.
  const pageOf = (href: string) =>
    Number(new RegExp("[?&]page=(\\d+)").exec(href)?.[1]);
  const failed = (status: number, body: string) => ({
    ok: false,
    status,
    json: async () => ({}),
    text: async () => body,
  });

  it("resolves the group once and pages by its numeric id", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.endsWith("/groups/slopkit")) return json({ id: 42 });
      if (pageOf(href) === 1) return json([project(1, "slopkit/agency")]);
      return json([]);
    });

    const projects = await listGroupProjects("slopkit", {
      fetchImpl: fetchImpl as never,
      api: "https://gitlab.example/api/v4",
      token: "t",
    });

    expect(projects.map((p) => p.id)).toEqual([1]);
    const urls = fetchImpl.mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual([
      "https://gitlab.example/api/v4/groups/slopkit",
      "https://gitlab.example/api/v4/groups/42/projects?per_page=100&page=1&include_subgroups=true",
      "https://gitlab.example/api/v4/groups/42/projects?per_page=100&page=2&include_subgroups=true",
    ]);
    // The request that returns 500 on this instance must never be made.
    expect(urls.some((u) => u.includes("/groups/slopkit/projects"))).toBe(false);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("asks the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    vi.stubEnv("CI_API_V4_URL", "https://pipeline.example/api/v4");
    vi.stubEnv("GITLAB_HOST", "session.example");
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      return String(url).endsWith("/groups/slopkit")
        ? json({ id: 42 })
        : json([]);
    });

    // No explicit `api`: the helper resolves it, per request.
    await listGroupProjects("slopkit", {
      fetchImpl: fetchImpl as never,
      token: "t",
    });

    expect(urls[0]).toBe("https://pipeline.example/api/v4/groups/slopkit");
  });

  it("fails with the resolve error before asking for any project", async () => {
    const fetchImpl = vi.fn(async () => failed(500, "boom"));
    await expect(
      listGroupProjects("slopkit", { fetchImpl: fetchImpl as never, api: "a", token: "t" }),
    ).rejects.toThrow("resolve group slopkit: 500 boom");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("keeps the list-projects error prefix for a failed page", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("/groups/slopkit") ? json({ id: 42 }) : failed(500, "boom")
    );
    await expect(
      listGroupProjects("slopkit", { fetchImpl: fetchImpl as never, api: "a", token: "t" }),
    ).rejects.toThrow("list projects: 500 boom");
  });

  it("fails loudly when the resolve returns no numeric id", async () => {
    // Without the guard this pages `/groups/undefined/projects` forever.
    const fetchImpl = vi.fn(async () => json([]));
    await expect(
      listGroupProjects("slopkit", { fetchImpl: fetchImpl as never, api: "a", token: "t" }),
    ).rejects.toThrow("resolve group slopkit: no numeric id in response");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops on the first empty page and keeps page order", async () => {
    const first = Array.from({ length: 100 }, (_, i) => project(i + 1, `slopkit/p${i + 1}`));
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.endsWith("/groups/slopkit")) return json({ id: 42 });
      return pageOf(href) === 1 ? json(first) : json([]);
    });

    const projects = await listGroupProjects("slopkit", {
      fetchImpl: fetchImpl as never,
      api: "a",
      token: "t",
    });

    expect(projects.map((p) => p.id)).toEqual(first.map((p) => p.id));
    const projectCalls = fetchImpl.mock.calls.filter((c) => !String(c[0]).endsWith("/groups/slopkit"));
    expect(projectCalls).toHaveLength(2);
  });

  it("honours the injected api and token", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).endsWith("/groups/slopkit") ? json({ id: 42 }) : json([])
    );

    await listGroupProjects("slopkit", {
      fetchImpl: fetchImpl as never,
      api: "https://custom.example/api/v4",
      token: "secret-token",
    });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe("https://custom.example/api/v4/groups/slopkit");
    expect(init?.headers).toEqual({ "PRIVATE-TOKEN": "secret-token" });
  });
});
