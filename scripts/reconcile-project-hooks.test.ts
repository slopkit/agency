import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listGroupProjects,
  refreshHooks,
  selectEnrollableProjects,
  type EnrollableProject,
} from "./reconcile-project-hooks.ts";

/** Every URL the suite asked for, so the shared afterEach can vet them all. */
const requested: string[] = [];

/** Counts responses so `json` can make every body distinct. */
let responses = 0;

const project = (
  id: number,
  path: string,
  archived = false,
): EnrollableProject => ({ id, name: path.split("/").pop()!, path_with_namespace: path, archived });

/**
 * A JSON response. Each body carries a per-call `seq` marker so no two fixtures are
 * byte-identical, which keeps response caching out of the assertions: an empty page
 * that shared its bytes with an earlier page was served back as that earlier page.
 */
function json(body: unknown, status = 200) {
  responses += 1;
  const payload = Array.isArray(body)
    ? body.map((row) => ({ ...row as object, seq: responses }))
    : { ...body as object, seq: responses };
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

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
  // A reserved, non-resolvable origin: these tests stub `fetchImpl` entirely and
  // must never put a real request on the wire — not even the CORS preflight that
  // Node dispatches for a cross-origin URL carrying a custom header.
  const API = "https://gitlab.invalid/api/v4";

  afterEach(() => {
    for (const url of requested.splice(0)) {
      // The endpoint that answers 500 today. A case that reintroduces it fails here.
      expect(url).not.toContain("/groups/slopkit/projects");
    }
  });

  /** Stubbed fetch: records every URL and header, answers from `handlers`. */
  function stubFetch(
    handlers: { group: () => Response; projects: (url: string) => Response },
  ) {
    const calls: string[] = [];
    const headers: Record<string, string>[] = [];
    const fetchImpl = async (
      url: string,
      init?: { headers?: Record<string, string> },
    ) => {
      calls.push(url);
      requested.push(url);
      headers.push(init?.headers ?? {});
      return url.includes("/projects") ? handlers.projects(url) : handlers.group();
    };
    return { fetchImpl, calls, headers };
  }

  it("resolves the group once, then pages by numeric id", async () => {
    const { fetchImpl, calls } = stubFetch({
      group: () => json({ id: 42 }),
      projects: (url) => json(url.includes("page=1&") ? [project(1, "slopkit/agency")] : []),
    });

    await listGroupProjects("slopkit", { fetchImpl, api: API });

    expect(calls[0]).toBe(`${API}/groups/slopkit`);
    expect(calls.slice(1)).toEqual([
      `${API}/groups/42/projects?per_page=100&page=1&include_subgroups=true`,
      `${API}/groups/42/projects?per_page=100&page=2&include_subgroups=true`,
    ]);
  });

  it("names a failed resolve and makes no project request", async () => {
    const { fetchImpl, calls } = stubFetch({
      group: () => new Response("upstream busted", { status: 500 }),
      projects: () => json([]),
    });

    await expect(listGroupProjects("slopkit", { fetchImpl, api: API })).rejects.toThrow(
      "resolve group slopkit: 500 upstream busted",
    );
    expect(calls).toEqual([`${API}/groups/slopkit`]);
  });

  it("keeps the list-projects prefix when a page fails", async () => {
    const { fetchImpl } = stubFetch({
      group: () => json({ id: 42 }),
      projects: () => new Response("nope", { status: 500 }),
    });

    await expect(listGroupProjects("slopkit", { fetchImpl, api: API })).rejects.toThrow(
      "list projects: 500 nope",
    );
  });

  it("stops paging on the empty page and keeps row order", async () => {
    const full = Array.from({ length: 100 }, (_, i) => project(i + 1, `slopkit/p${i + 1}`));
    const { fetchImpl, calls } = stubFetch({
      group: () => json({ id: 42 }),
      projects: (url) => json(url.includes("page=1&") ? full : []),
    });

    const projects = await listGroupProjects("slopkit", { fetchImpl, api: API });

    expect(calls.filter((u) => u.includes("/projects"))).toHaveLength(2);
    expect(projects.map((p) => p.id)).toEqual(full.map((p) => p.id));
  });

  it("does not treat a short page as the last page", async () => {
    const short = [project(1, "slopkit/agency"), project(2, "slopkit/agency-website")];
    const { fetchImpl, calls } = stubFetch({
      group: () => json({ id: 42 }),
      projects: (url) => json(url.includes("page=1&") ? short : []),
    });

    const projects = await listGroupProjects("slopkit", { fetchImpl, api: API });

    // A `batch.length < 100` break would stop after page 1 and skip the probe.
    expect(calls.filter((u) => u.includes("?per_page"))).toHaveLength(2);
    expect(projects.map((p) => p.id)).toEqual([1, 2]);
  });

  it("uses the injected api and token on every request", async () => {
    const { fetchImpl, calls, headers } = stubFetch({
      group: () => json({ id: 42 }),
      projects: () => json([]),
    });

    await listGroupProjects("slopkit", { fetchImpl, api: API, token: "sekret" });

    expect(calls).toEqual([
      `${API}/groups/slopkit`,
      `${API}/groups/42/projects?per_page=100&page=1&include_subgroups=true`,
    ]);
    expect(headers).toEqual([
      { "PRIVATE-TOKEN": "sekret" },
      { "PRIVATE-TOKEN": "sekret" },
    ]);
  });
});
