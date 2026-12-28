import { describe, expect, it, vi } from "vitest";
import { cloneDepthForRole, resolveJobClone } from "./clone.ts";

function mockProjectAndMr(opts: {
  source_branch: string;
  target_branch: string;
}) {
  return vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith("/projects/42")) {
      return new Response(
        JSON.stringify({
          http_url_to_repo: "https://gitlab.example/g/p.git",
        }),
        { status: 200 },
      );
    }
    if (u.includes("/merge_requests/7")) {
      return new Response(JSON.stringify(opts), { status: 200 });
    }
    return new Response("no", { status: 404 });
  });
}

describe("resolveJobClone", () => {
  it("returns http_url_to_repo and source_branch by default", async () => {
    const fetchFn = mockProjectAndMr({
      source_branch: "feature/x",
      target_branch: "main",
    });

    const result = await resolveJobClone({
      projectId: "42",
      mrIid: 7,
      apiUrl: "https://gitlab.example/api/v4",
      token: "tok",
      fetchFn: fetchFn as typeof fetch,
    });

    expect(result).toEqual({
      cloneUrl: "https://gitlab.example/g/p.git",
      branch: "feature/x",
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("returns target_branch when branch preference is target (post-merge split)", async () => {
    const fetchFn = mockProjectAndMr({
      source_branch: "spec/demo",
      target_branch: "main",
    });

    const result = await resolveJobClone({
      projectId: "42",
      mrIid: 7,
      apiUrl: "https://gitlab.example/api/v4",
      token: "tok",
      branch: "target",
      fetchFn: fetchFn as typeof fetch,
    });

    expect(result).toEqual({
      cloneUrl: "https://gitlab.example/g/p.git",
      branch: "main",
    });
  });

  it("skips the MR lookup on a direct-push documenter clone", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).endsWith("/projects/42")) {
        return new Response(
          JSON.stringify({
            http_url_to_repo: "https://gitlab.example/g/p.git",
            default_branch: "master",
          }),
          { status: 200 },
        );
      }
      return new Response("no", { status: 404 });
    });

    const result = await resolveJobClone({
      projectId: "42",
      mrIid: 0,
      apiUrl: "https://gitlab.example/api/v4",
      token: "tok",
      defaultBranch: "master",
      fetchFn: fetchFn as typeof fetch,
    });

    expect(result).toEqual({
      cloneUrl: "https://gitlab.example/g/p.git",
      branch: "master",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("gives both reads the shared request budget", async () => {
    // The wake path: a stalled GitLab used to leave these two reads with no
    // abort, which is a create that never happens and never fails.
    const signals: Array<AbortSignal | null | undefined> = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      signals.push(init.signal);
      return String(url).endsWith("/projects/42")
        ? new Response(
          JSON.stringify({ http_url_to_repo: "https://gitlab.example/g/p.git" }),
          { status: 200 },
        )
        : new Response(JSON.stringify({ source_branch: "main" }), {
          status: 200,
        });
    });
    await resolveJobClone({
      projectId: "42",
      mrIid: 7,
      apiUrl: "https://gitlab.example/api/v4",
      token: "tok",
      fetchFn: fetchFn as typeof fetch,
    });
    expect(signals).toHaveLength(2);
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("reads nothing with a known source branch and a cached clone URL", async () => {
    const fetchFn = mockProjectAndMr({
      source_branch: "feature/x",
      target_branch: "main",
    });
    const opts = {
      projectId: "42",
      mrIid: 7,
      apiUrl: "https://gitlab.example/api/v4",
      token: "tok",
      sourceBranch: "feature/x",
      cloneUrls: new Map<string, string>(),
      fetchFn: fetchFn as typeof fetch,
    };
    const expected = {
      cloneUrl: "https://gitlab.example/g/p.git",
      branch: "feature/x",
    };

    expect(await resolveJobClone(opts)).toEqual(expected);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await resolveJobClone(opts)).toEqual(expected);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("reads the target branch even when the source branch is known", async () => {
    const fetchFn = mockProjectAndMr({
      source_branch: "spec/demo",
      target_branch: "release",
    });

    const result = await resolveJobClone({
      projectId: "42",
      mrIid: 7,
      apiUrl: "https://gitlab.example/api/v4",
      token: "tok",
      branch: "target",
      sourceBranch: "spec/demo",
      fetchFn: fetchFn as typeof fetch,
    });

    expect(result.branch).toBe("release");
  });

  it("keeps two servers with the same project id apart", async () => {
    const fetchFn = vi.fn(async (url: string) =>
      new Response(
        JSON.stringify({
          http_url_to_repo: `https://${new URL(url).host}/g/p.git`,
        }),
        { status: 200 },
      )
    );
    const cloneUrls = new Map<string, string>();
    const cloneFrom = async (host: string) =>
      (await resolveJobClone({
        projectId: "42",
        mrIid: 7,
        apiUrl: `https://${host}/api/v4`,
        token: "tok",
        sourceBranch: "feature/x",
        cloneUrls,
        fetchFn: fetchFn as typeof fetch,
      })).cloneUrl;

    for (let round = 0; round < 2; round++) {
      expect(await cloneFrom("one.example")).toBe("https://one.example/g/p.git");
      expect(await cloneFrom("two.example")).toBe("https://two.example/g/p.git");
    }
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("still reads a default branch nobody named when the clone URL is cached", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          http_url_to_repo: "https://gitlab.example/g/p.git",
          default_branch: "trunk",
        }),
        { status: 200 },
      )
    );
    const opts = {
      projectId: "42",
      mrIid: 0,
      apiUrl: "https://gitlab.example/api/v4",
      token: "tok",
      cloneUrls: new Map<string, string>(),
      fetchFn: fetchFn as typeof fetch,
    };

    await resolveJobClone(opts);
    expect((await resolveJobClone(opts)).branch).toBe("trunk");
  });

  it("throws when project fetch fails", async () => {
    const fetchFn = vi.fn(async () => new Response("nope", { status: 403 }));
    const cloneUrls = new Map<string, string>();
    await expect(
      resolveJobClone({
        projectId: "1",
        mrIid: 1,
        apiUrl: "https://gitlab.example/api/v4",
        token: "tok",
        cloneUrls,
        fetchFn: fetchFn as typeof fetch,
      }),
    ).rejects.toThrow(/resolveJobClone project/);
    expect(cloneUrls.size).toBe(0);
  });
});

describe("cloneDepthForRole", () => {
  it("gives the roles that diff against the target the full history", () => {
    for (const role of ["janitor", "reviewer", "developer", "documenter"]) {
      expect(cloneDepthForRole(role)).toBe(0);
    }
    for (const role of ["tester", "steward", "planner", "scaffolder"]) {
      expect(cloneDepthForRole(role)).toBeUndefined();
    }
  });
});
