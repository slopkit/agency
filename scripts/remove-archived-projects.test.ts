import { describe, expect, it } from "vitest";
import { main } from "./remove-archived-projects.ts";

const OLD = "2026-01-01T00:00:00Z";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * `probeStatus` answers the dry run's `GET /projects/:id` read probe. The
 * fallback covers two requests now (the probe and the DELETE), so each is
 * routed on its method rather than on "not the group, not the listing".
 */
function stubFetch(projects: unknown[], deleteStatus: number, probeStatus = 200) {
  const calls: string[] = [];
  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/groups/slopkit%2Fdev-agency") && !url.includes("/projects")) {
      return json({ id: 7 });
    }
    // Only page 1 has rows; later pages are empty so the list loop ends.
    if (url.includes("/projects?")) {
      return json(url.includes("page=1") ? projects : []);
    }
    if ((init?.method ?? "GET") === "GET") {
      return probeStatus === 200
        ? json({ permissions: { project_access: { access_level: 50 } } })
        : new Response("Forbidden", { status: probeStatus });
    }
    return new Response("Forbidden", { status: deleteStatus });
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
  { id: 1, name: "test-a", path_with_namespace: "g/test-a", created_at: OLD },
  { id: 2, name: "test-b", path_with_namespace: "g/test-b", created_at: OLD },
];

describe("remove-archived-projects", () => {
  it("exits 0 on --dry-run and makes no DELETE", async () => {
    const { fetchImpl, calls } = stubFetch(TWO, 403);
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({ deleted: 0, failed: 0, dryRun: true });
    expect(summary!.failed).toBe(0);
    expect(lines.at(-1)).toBe("deleted=0 failed=0 dry-run=true");
    // Exactly one read on the first target, and no DELETE anywhere.
    expect(calls.filter((c) => /\/projects\/\d+(\?|$)/.test(c))).toEqual([
      expect.stringContaining("/projects/1"),
    ]);
    expect(calls.some((c) => c.includes("/projects/2"))).toBe(false);
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=50)"]);
  });

  it("--dry-run fails when the probe answers 403, and still deletes nothing", async () => {
    const { fetchImpl, calls } = stubFetch(TWO, 202, 403);
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({ deleted: 0, failed: 1, dryRun: true });
    expect(
      lines.filter((l) => l.startsWith("probe: token cannot read")),
    ).toEqual([
      "probe: token cannot read g/test-a — the token, not the selection, is the problem",
    ]);
    expect(lines.at(-1)).toBe("deleted=0 failed=1 dry-run=true");
    expect(calls.some((c) => c.includes("/projects/1") && c.includes("?"))).toBe(false);
    // Every request touching a project id is the one GET probe.
    expect(calls.filter((c) => /\/projects\/\d+$/.test(c))).toHaveLength(1);
  });

  it("counts a 403 on every DELETE as failed and exits 1", async () => {
    const { fetchImpl } = stubFetch(TWO, 403);
    const { log, logError, lines } = capture();
    const summary = await main({
      args: [],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({ deleted: 0, failed: 2, dryRun: false });
    expect(lines.at(-1)).toBe("deleted=0 failed=2 dry-run=false");
    // The capability hint is printed once, without token detail.
    const hints = lines.filter((l) => l.startsWith("hint: token lacks Owner"));
    expect(hints).toHaveLength(1);
    expect(hints[0]).toContain("slopkit/dev-agency");
    // The hint names the group, never the credential.
    expect(hints[0]).not.toContain("glpat");
    expect(hints[0].split(" ")).not.toContain("t");
  });

  it("counts 202 as deleted", async () => {
    const { fetchImpl } = stubFetch(
      [{ id: 3, name: "x", path_with_namespace: "g/x", created_at: OLD }],
      202,
    );
    const { log, logError } = capture();
    const summary = await main({
      args: [],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary?.deleted).toBe(1);
    expect(summary?.failed).toBe(0);
  });

  it("returns null when the token is missing", async () => {
    const { fetchImpl } = stubFetch([], 200);
    const { log, logError } = capture();
    expect(
      await main({ args: [], env: {}, fetchImpl, log, logError }),
    ).toBeNull();
  });
});
