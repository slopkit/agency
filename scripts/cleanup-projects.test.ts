import { describe, expect, it } from "vitest";
import { main } from "./cleanup-projects.ts";

const OLD = "2026-01-01T00:00:00Z";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Group, one page of projects (page 1 only), then `archiveStatus` per archive.
 * `probeStatus` answers the dry run's `GET /projects/:id` read probe; the
 * fallback is routed separately because it now covers two different requests.
 */
function stubFetch(
  projects: unknown[],
  archiveStatus: number,
  probeStatus = 200,
) {
  const calls: string[] = [];
  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/groups/") && !url.includes("/projects")) {
      return json({ id: 7 });
    }
    if (url.includes("/projects?")) {
      return json(url.includes("page=1") ? projects : []);
    }
    if ((init?.method ?? "GET") === "GET") {
      return probeStatus === 200
        ? json({ permissions: { project_access: { access_level: 50 } } })
        : new Response("Forbidden", { status: probeStatus });
    }
    return new Response("Forbidden", { status: archiveStatus });
  };
  return { fetchImpl, calls };
}

function capture() {
  const lines: string[] = [];
  return {
    log: (...a: unknown[]) => lines.push(a.join(" ")),
    logError: (...a: unknown[]) => lines.push(a.join(" ")),
    lines,
  };
}

const TWO = [
  {
    id: 1,
    name: "test-a",
    path_with_namespace: "g/test-a",
    archived: false,
    created_at: OLD,
  },
  {
    id: 2,
    name: "test-b",
    path_with_namespace: "g/test-b",
    archived: false,
    created_at: OLD,
  },
];

describe("cleanup-projects", () => {
  it("states the outcome and fails when every archive 403s", async () => {
    const { log, logError, lines } = capture();
    const summary = await main({
      args: [],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl: stubFetch(TWO, 403).fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({
      archived: 0,
      failed: 2,
      skipped: 0,
      dryRun: false,
    });
    expect(lines.at(-1)).toBe("archived=0 failed=2 skipped=0 dry-run=false");
    expect(
      lines.filter((l) => l.startsWith("hint: token lacks Owner")),
    ).toHaveLength(1);
  });

  it("exits 0 on --dry-run and makes no archive request", async () => {
    const { log, logError, lines } = capture();
    const { fetchImpl, calls } = stubFetch(TWO, 403);
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({
      archived: 0,
      failed: 0,
      skipped: 0,
      dryRun: true,
    });
    expect(calls.some((c) => c.includes("/archive"))).toBe(false);
    expect(lines.at(-1)).toBe("archived=0 failed=0 skipped=0 dry-run=true");
  });

  it("--dry-run probes one target with a read and names the access level", async () => {
    const { log, logError, lines } = capture();
    const { fetchImpl, calls } = stubFetch(TWO, 403);
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary?.failed).toBe(0);
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=50)"]);
    // The probe is a read: one GET on the first target, never the second.
    const projectGets = calls.filter((c) =>
      /\/projects\/\d+(\?|$)/.test(c)
    );
    expect(projectGets).toHaveLength(1);
    expect(projectGets[0]).toContain("/projects/1");
  });

  it("--dry-run fails when the probe answers 403, and still archives nothing", async () => {
    const { log, logError, lines } = capture();
    const { fetchImpl, calls } = stubFetch(TWO, 403, 403);
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({
      archived: 0,
      failed: 1,
      skipped: 0,
      dryRun: true,
    });
    expect(
      lines.filter((l) => l.startsWith("probe: token cannot read")),
    ).toEqual([
      "probe: token cannot read g/test-a — the token, not the selection, is the problem",
    ]);
    expect(calls.some((c) => c.includes("/archive"))).toBe(false);
  });

  it("--dry-run probes nothing when the selection is empty", async () => {
    const { log, logError } = capture();
    const { fetchImpl, calls } = stubFetch([], 403, 403);
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary?.failed).toBe(0);
    expect(calls.some((c) => /\/projects\/\d+(\?|$)/.test(c))).toBe(false);
  });
});
