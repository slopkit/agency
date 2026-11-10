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

  it("throws when project fetch fails", async () => {
    const fetchFn = vi.fn(async () => new Response("nope", { status: 403 }));
    await expect(
      resolveJobClone({
        projectId: "1",
        mrIid: 1,
        apiUrl: "https://gitlab.example/api/v4",
        token: "tok",
        fetchFn: fetchFn as typeof fetch,
      }),
    ).rejects.toThrow(/resolveJobClone project/);
  });
});

describe("cloneDepthForRole", () => {
  it("gives the janitor the full history and leaves every other role on default", () => {
    expect(cloneDepthForRole("janitor")).toBe(0);
    for (const role of ["developer", "tester", "reviewer", "steward"]) {
      expect(cloneDepthForRole(role)).toBeUndefined();
    }
  });
});
