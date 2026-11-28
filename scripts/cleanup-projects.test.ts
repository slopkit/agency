import { describe, expect, it } from "vitest";
import { main } from "./cleanup-projects.ts";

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
 * Group, one page of projects (page 1 only), then `archiveStatus` per archive.
 * `probe` answers the dry run's `GET /projects/:id` read probe; the fallback is
 * routed separately because it covers two different requests.
 */
function stubFetch(
  projects: unknown[],
  archiveStatus: number,
  probe: ProbeAnswer = PROBE_OWNER,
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
      return probe.status === 200
        ? json(probe.body)
        : new Response("Forbidden", { status: probe.status });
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
    // Archiving needs Maintainer, so that is the role the hint names.
    expect(
      lines.filter((l) => l.startsWith("hint: token lacks Maintainer")),
    ).toEqual([
      "hint: token lacks Maintainer on slopkit/dev-agency — grants are a human action",
    ]);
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

  it("--dry-run passes at Maintainer, the level archiving needs", async () => {
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl: stubFetch(TWO, 403, {
        status: 200,
        body: { permissions: { project_access: { access_level: 40 } } },
      }).fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({
      archived: 0,
      failed: 0,
      skipped: 0,
      dryRun: true,
    });
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=40)"]);
    expect(lines.some((l) => l.includes("is below the"))).toBe(false);
    expect(lines.at(-1)).toBe("archived=0 failed=0 skipped=0 dry-run=true");
  });

  it("--dry-run reads a group membership when project_access is null", async () => {
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl: stubFetch(TWO, 403, {
        status: 200,
        body: {
          permissions: {
            project_access: null,
            group_access: { access_level: 40 },
          },
        },
      }).fetchImpl,
      log,
      logError,
    });
    expect(summary?.failed).toBe(0);
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=40)"]);
  });

  it("--dry-run prints unread and fails nothing when no level is a number", async () => {
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl: stubFetch(TWO, 403, {
        status: 200,
        body: { permissions: {} },
      }).fetchImpl,
      log,
      logError,
    });
    expect(summary).toEqual({
      archived: 0,
      failed: 0,
      skipped: 0,
      dryRun: true,
    });
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=unread)"]);
    expect(lines.at(-1)).toBe("archived=0 failed=0 skipped=0 dry-run=true");
  });

  it("--dry-run prints unread when the probe body is not an object", async () => {
    const { log, logError, lines } = capture();
    const summary = await main({
      args: ["--dry-run"],
      env: { GITLAB_CLEANUP_TOKEN: "t" },
      fetchImpl: stubFetch(TWO, 403, { status: 200, body: null }).fetchImpl,
      log,
      logError,
    });
    // A shape this code does not understand reads as unknown, and fails nothing.
    expect(summary).toEqual({
      archived: 0,
      failed: 0,
      skipped: 0,
      dryRun: true,
    });
    expect(
      lines.filter((l) => l.startsWith("probe: token can read")),
    ).toEqual(["probe: token can read g/test-a (access_level=unread)"]);
  });

  it("--dry-run fails when the probe answers 403, and still archives nothing", async () => {
    const { log, logError, lines } = capture();
    const { fetchImpl, calls } = stubFetch(TWO, 403, { status: 403 });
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

  it("calls the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const { log, logError } = capture();
    const { fetchImpl, calls } = stubFetch(TWO, 403);
    await main({
      args: [],
      env: {
        GITLAB_CLEANUP_TOKEN: "t",
        GITLAB_HOST: "session.example",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
      },
      fetchImpl,
      log,
      logError,
    });
    // The nightly scan names the instance the pipeline dispatched, not the
    // host variable that happens to sit beside it.
    expect(new URL(calls[0]).origin).toBe("https://pipeline.example");
  });

  it("reaches a foreign instance when the job sets only CI_API_V4_URL", async () => {
    const { log, logError } = capture();
    const { fetchImpl, calls } = stubFetch(TWO, 403);
    await main({
      args: [],
      env: {
        GITLAB_CLEANUP_TOKEN: "t",
        CI_API_V4_URL: "https://child.example/api/v4/",
      },
      fetchImpl,
      log,
      logError,
    });
    // Child projects set no GITLAB_HOST; before this change they fell back to
    // the agency instance instead of their own.
    expect(new URL(calls[0]).origin).toBe("https://child.example");
    expect(calls[0]).toBe(
      "https://child.example/api/v4/groups/slopkit%2Fdev-agency",
    );
  });

  it("--dry-run probes nothing when the selection is empty", async () => {
    const { log, logError } = capture();
    const { fetchImpl, calls } = stubFetch([], 403, { status: 403 });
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

describe("the credential a sweep carries", () => {
  it("keeps its own override order, and none of it frozen at import", async () => {
    const seen: string[] = [];
    const fetchImpl = async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      const headers = init?.headers as Record<string, string>;
      if (url.includes("/groups/") && !url.includes("/projects")) {
        seen.push(headers["PRIVATE-TOKEN"] ?? "");
        return json({ id: 7 });
      }
      return json([]);
    };
    const capture = () => ({ log: () => {}, logError: () => {} });

    // The archive sweep accepts the narrower cleanup token first.
    await main({
      args: ["--dry-run"],
      env: {
        GITLAB_CLEANUP_TOKEN: "cleanup-token",
        GITLAB_TOKEN: "general-token",
      },
      fetchImpl,
      ...capture(),
    });
    // Without it, the general one is used; nothing was resolved at import.
    await main({
      args: ["--dry-run"],
      env: { GITLAB_TOKEN: "second-token" },
      fetchImpl,
      ...capture(),
    });

    expect(seen).toEqual(["cleanup-token", "second-token"]);
  });
});
