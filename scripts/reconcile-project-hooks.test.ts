import { describe, expect, it, vi } from "vitest";
import {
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
