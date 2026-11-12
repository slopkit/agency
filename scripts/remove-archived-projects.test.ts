import { describe, expect, it } from "vitest";
import { main } from "./remove-archived-projects.ts";

const OLD = "2026-01-01T00:00:00Z";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type ProbeAnswer = { status: number; body?: unknown };

/** A token that is Owner through direct project membership. */
const PROBE_OWNER: ProbeAnswer = {
  status: 200,
  body: { permissions: { project_access: { access_level: 50 } } },
};

/**
 * `probe` answers the dry run's `GET /projects/:id` read probe. The fallback
 * covers two requests now (the probe and the DELETE), so each is routed on its
 * method rather than on "not the group, not the listing".
 */
function stubFetch(
  projects: unknown[],
  deleteStatus: number,
  probe: ProbeAnswer = PROBE_OWNER,
) {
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
      return probe.status === 200
        ? json(probe.body)
        : new Response("Forbidden", { status: probe.status });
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

  it("--dry-run fails at Maintainer: deleting needs Owner, and says so", async () => {
    const { fetchImpl, calls } = stubFetch(TWO, 202, {
      status: 200,
      body: { permissions: { project_access: { access_level: 40 } } },
    });
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({ deleted: 0, failed: 1, dryRun: true });
    expect(lines).toContain(
      "probe: access_level 40 is below the 50 this run needs to delete — deleting needs Owner on slopkit/dev-agency, and grants are a human action",
    );
    // The run's own summary and exit code carry the verdict; no new counter.
    expect(lines.at(-1)).toBe("deleted=0 failed=1 dry-run=true");
    // The listing still prints: a human sees what the real run would delete.
    expect(lines.filter((l) => l.startsWith("- g/test-"))).toHaveLength(2);
    expect(calls.some((c) => c.includes("/projects/1") && c.includes("?"))).toBe(false);
    expect(calls.filter((c) => /\/projects\/\d+$/.test(c))).toHaveLength(1);
  });

  it("--dry-run reads a group membership when project_access is null", async () => {
    const { fetchImpl } = stubFetch(TWO, 202, {
      status: 200,
      body: {
        permissions: {
          project_access: null,
          group_access: { access_level: 40 },
        },
      },
    });
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    // The number comes from `group_access`, so the verdict is a real 40, not
    // `unread` and not a false 50.
    expect(summary).toEqual({ deleted: 0, failed: 1, dryRun: true });
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=40)"]);
    expect(lines.some((l) => l.includes("is below the 50"))).toBe(true);
  });

  it("--dry-run prints unread and fails nothing when no level is a number", async () => {
    const { fetchImpl } = stubFetch(TWO, 202, {
      status: 200,
      body: { permissions: { project_access: { access_level: null } } },
    });
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({ deleted: 0, failed: 0, dryRun: true });
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=unread)"]);
    expect(lines.at(-1)).toBe("deleted=0 failed=0 dry-run=true");
  });

  it("--dry-run fails when the probe answers 403, and still deletes nothing", async () => {
    const { fetchImpl, calls } = stubFetch(TWO, 202, { status: 403 });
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

  it("calls the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const { fetchImpl, calls } = stubFetch(TWO, 202);
    const { log, logError } = capture();
    await main({
      args: [],
      env: {
        GITLAB_TOKEN: "t",
        GITLAB_HOST: "session.example",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
      },
      fetchImpl,
      log,
      logError,
    });
    // The deletion run and the report beside it must name one instance.
    expect(new URL(calls[0]).origin).toBe("https://pipeline.example");
  });

  it("reaches a foreign instance when the job sets only CI_API_V4_URL", async () => {
    const { fetchImpl, calls } = stubFetch(TWO, 202);
    const { log, logError } = capture();
    await main({
      args: [],
      env: { GITLAB_TOKEN: "t", CI_API_V4_URL: "https://child.example/api/v4/" },
      fetchImpl,
      log,
      logError,
    });
    expect(new URL(calls[0]).origin).toBe("https://child.example");
    expect(calls[0]).toBe(
      "https://child.example/api/v4/groups/slopkit%2Fdev-agency",
    );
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
