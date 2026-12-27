import { afterEach, describe, expect, it, vi } from "vitest";
import { splitGroupProjects } from "../src/gitlab/group-projects.ts";
import {
  listGroupProjects,
  main,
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
      project(6, "slopkit/kit-memory-flat-wiki"),
      project(7, "slopkit/kit-memory-tiered"),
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
  // A page that announces no next one: the walk ends on the absent cursor as
  // well as on a short batch, and reading a header is what tells them apart.
  const json = (body: unknown, next?: string) => ({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: (name: string) => (name === "x-next-page" ? next ?? null : null) },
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
      // A full page, so the walk asks for the next one; it stops there because
      // that page is empty.
      if (pageOf(href) === 1) {
        return json([
          project(1, "slopkit/agency"),
          ...Array.from({ length: 99 }, (_, i) => project(i + 2, `slopkit/p${i + 2}`)),
        ], "2");
      }
      return json([]);
    });

    const { projects, shared } = await listGroupProjects("slopkit", {
      fetchImpl: fetchImpl as never,
      api: "https://gitlab.example/api/v4",
      token: "t",
    });

    expect(projects[0]?.id).toBe(1);
    expect(projects).toHaveLength(100);
    expect(shared).toEqual([]);
    const urls = fetchImpl.mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual([
      "https://gitlab.example/api/v4/groups/slopkit",
      "https://gitlab.example/api/v4/groups/42/projects?per_page=100&include_subgroups=true&with_shared=false&page=1",
      "https://gitlab.example/api/v4/groups/42/projects?per_page=100&include_subgroups=true&with_shared=false&page=2",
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
      return pageOf(href) === 1 ? json(first, "2") : json([]);
    });

    const { projects } = await listGroupProjects("slopkit", {
      fetchImpl: fetchImpl as never,
      api: "a",
      token: "t",
    });

    expect(projects.map((p) => p.id)).toEqual(first.map((p) => p.id));
    const projectCalls = fetchImpl.mock.calls.filter((c) => !String(c[0]).endsWith("/groups/slopkit"));
    expect(projectCalls).toHaveLength(2);
  });

  it("takes its credential from the shared rule at call time", async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push(headers["PRIVATE-TOKEN"] ?? "");
      return String(url).endsWith("/groups/slopkit") ? json({ id: 42 }) : json([]);
    });

    vi.stubEnv("GITLAB_TOKEN", "first-token");
    await listGroupProjects("slopkit", { fetchImpl: fetchImpl as never });
    vi.stubEnv("GITLAB_TOKEN", "second-token");
    await listGroupProjects("slopkit", { fetchImpl: fetchImpl as never });

    // Two requests per call: the group resolve, then one empty project page.
    expect(seen).toEqual(["first-token", "first-token", "second-token", "second-token"]);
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
    expect(init?.headers).toEqual({
      Accept: "application/json",
      "PRIVATE-TOKEN": "secret-token",
    });
  });
});

describe("splitGroupProjects", () => {
  it("keeps the group's own non-archived projects and splits out shared rows", () => {
    const rows = [
      project(1, "slopkit/agency"),
      project(2, "slopkit/sub/real"),
      project(3, "wsosnowski/life-butler"),
      project(4, "slopkit/old", true),
      project(5, "slopkit/dev-agency/test-abc"),
      project(6, "slopkit-other/sibling"),
    ];
    const { projects, shared } = splitGroupProjects(rows, "slopkit");
    expect(projects.map((p) => p.path_with_namespace)).toEqual([
      "slopkit/agency",
      "slopkit/sub/real",
      "slopkit/dev-agency/test-abc",
    ]);
    expect(shared.map((p) => p.path_with_namespace)).toEqual([
      "wsosnowski/life-butler",
      "slopkit-other/sibling",
    ]);
  });
});

describe("main", () => {
  const json = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  });
  const env = {
    GITLAB_TOKEN: "t",
    KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
    KIT_WEBHOOK_TOKEN: "hook-secret",
  };
  const listingFetch = (projects: EnrollableProject[]) =>
    vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("/groups/slopkit")
        ? json({ id: 42 })
        : json(projects)
    );

  it("skips a shared project, names it, counts it and exits 0", async () => {
    const lines: string[] = [];
    const refreshed: string[] = [];
    const code = await main({
      env,
      fetchImpl: listingFetch([
        project(102, "slopkit/agency"),
        project(275, "wsosnowski/life-butler"),
      ]) as never,
      refreshProject: async (p) => {
        refreshed.push(p.path_with_namespace);
      },
      log: (line) => lines.push(line),
      logError: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(refreshed).toEqual(["slopkit/agency"]);
    expect(lines).toContain(
      "skip shared project=wsosnowski/life-butler (not a project of group slopkit)",
    );
    expect(lines).toEqual([
      "refresh-webhooks group=slopkit projects=1/2 shared=1 dry-run=false",
      "skip shared project=wsosnowski/life-butler (not a project of group slopkit)",
      "hook refreshed id=102 project=slopkit/agency",
      "refresh-webhooks done updated=1 failed=0",
    ]);
  });

  it("still names and fails a group project whose hook answers 403", async () => {
    const lines: string[] = [];
    const code = await main({
      env,
      fetchImpl: listingFetch([project(102, "slopkit/agency")]) as never,
      refreshProject: async () => {
        throw new Error("list hooks: 403");
      },
      log: (line) => lines.push(line),
      logError: (line) => lines.push(line),
    });
    expect(code).toBe(1);
    expect(lines).toContain(
      "hook refresh FAILED project=slopkit/agency: list hooks: 403",
    );
    expect(lines.at(-1)).toBe("refresh-webhooks done updated=0 failed=1");
  });

  it("lists only the group's projects on --dry-run", async () => {
    const lines: string[] = [];
    const code = await main({
      args: ["--dry-run"],
      env,
      fetchImpl: listingFetch([
        project(102, "slopkit/agency"),
        project(275, "wsosnowski/life-butler"),
      ]) as never,
      log: (line) => lines.push(line),
      logError: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(lines).toContain("would refresh slopkit/agency (102)");
    expect(lines.some((l) => l.includes("wsosnowski/life-butler"))).toBe(true);
    expect(lines.some((l) => l.includes("would refresh wsosnowski"))).toBe(false);
  });
});
