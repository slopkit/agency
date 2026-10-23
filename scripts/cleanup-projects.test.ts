import { describe, expect, it } from "vitest";
import { main } from "./cleanup-projects.ts";

const OLD = "2026-01-01T00:00:00Z";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Group, one page of projects (page 1 only), then `archiveStatus` per archive. */
function stubFetch(projects: unknown[], archiveStatus: number) {
  const calls: string[] = [];
  const fetchImpl = async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/groups/") && !url.includes("/projects")) {
      return json({ id: 7 });
    }
    if (url.includes("/projects?")) {
      return json(url.includes("page=1") ? projects : []);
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
});
