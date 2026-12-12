import { describe, expect, it } from "vitest";
import {
  type HookEvent,
  main,
  mapLimit,
  renderHookLine,
  summarizeHook,
} from "./report-webhook-deliveries.ts";

const NOW = new Date("2026-12-12T09:00:00Z");
const SINCE = new Date("2026-12-11T09:00:00Z");

function mrEvent(at: string, iid: number, status: number | string = 400): HookEvent {
  return {
    created_at: at,
    trigger: "merge_request_hooks",
    response_status: status,
    request_data: { object_kind: "merge_request", object_attributes: { iid } },
  };
}

describe("summarizeHook", () => {
  it("counts only deliveries inside the window, by status, kind and MR", () => {
    const summary = summarizeHook("slopkit/agency", 47, [
      mrEvent("2026-12-12T07:18:02.000Z", 288),
      mrEvent("2026-12-12T07:13:00.000Z", 288),
      mrEvent("2026-12-12T07:12:00.000Z", 245),
      {
        created_at: "2026-12-12T05:40:00.000Z",
        trigger: "pipeline_hooks",
        response_status: "internal error",
        request_data: { object_kind: "pipeline", merge_request: { iid: 3 } },
      },
      mrEvent("2026-12-10T07:00:00.000Z", 200),
    ], SINCE);
    expect(summary.refused).toBe(4);
    expect(summary.mrs).toEqual([288, 245, 3]);
    expect(renderHookLine(summary)).toBe(
      "webhook-deliveries: slopkit/agency hook=47 refused=4" +
        " (400 x3, internal error x1)" +
        " kinds=merge_request_hooks x3,pipeline_hooks x1" +
        " newest=2026-12-12T07:18:02Z mr=!288,!245,!3",
    );
  });
});

describe("mapLimit", () => {
  it("keeps input order and never runs more than the limit at once", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, n));
      running -= 1;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBe(2);
  });
});

type Route = (url: URL) => { status?: number; body: unknown; next?: string };

function fakeFetch(route: Route) {
  const calls: string[] = [];
  const fetchImpl = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    const { status = 200, body, next = "" } = route(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "x-next-page": next },
    });
  };
  return { fetchImpl, calls };
}

async function run(route: Route) {
  const lines: string[] = [];
  const errors: string[] = [];
  const { fetchImpl, calls } = fakeFetch(route);
  const code = await main({
    args: ["--group", "slopkit"],
    env: { GITLAB_TOKEN: "t", GITLAB_HOST: "gitlab.example" },
    fetchImpl,
    now: NOW,
    log: (l) => lines.push(l),
    logError: (l) => errors.push(l),
  });
  return { code, lines, errors, calls };
}

describe("report-webhook-deliveries main", () => {
  it("names each project with refused relay deliveries and sums them up", async () => {
    const { code, lines, calls } = await run((url) => {
      const p = url.pathname;
      if (p.endsWith("/groups/slopkit/projects")) {
        return {
          body: [
            { id: 102, path_with_namespace: "slopkit/agency" },
            { id: 1005, path_with_namespace: "slopkit/mob" },
          ],
        };
      }
      if (p.endsWith("/projects/102/hooks")) {
        return {
          body: [
            { id: 47, url: "https://relay.example/hooks/gitlab" },
            { id: 9, url: "https://elsewhere.example/ci" },
          ],
        };
      }
      if (p.endsWith("/projects/1005/hooks")) {
        return { body: [{ id: 672, url: "https://relay.example/hooks/gitlab" }] };
      }
      if (p.endsWith("/projects/102/hooks/47/events")) {
        return url.searchParams.get("status") === "client_failure"
          ? { body: [mrEvent("2026-12-12T07:18:02.000Z", 288)] }
          : { body: [] };
      }
      if (p.endsWith("/projects/1005/hooks/672/events")) return { body: [] };
      throw new Error(`unexpected ${p}`);
    });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "webhook-deliveries: slopkit/agency hook=47 refused=1 (400 x1)" +
      " kinds=merge_request_hooks x1 newest=2026-12-12T07:18:02Z mr=!288",
      "webhook-deliveries: projects=2 hooks=2 refused=1 in 1 project(s)" +
      " since=2026-12-11T09:00:00Z unread=0",
    ]);
    expect(calls.some((c) => c.includes("/hooks/9/"))).toBe(false);
  });

  it("stops paging a hook once its deliveries are older than the window", async () => {
    const { calls } = await run((url) => {
      const p = url.pathname;
      if (p.endsWith("/projects")) {
        return { body: [{ id: 1, path_with_namespace: "g/p" }] };
      }
      if (p.endsWith("/hooks")) {
        return { body: [{ id: 2, url: "https://r.example/hooks/gitlab" }] };
      }
      const page = url.searchParams.get("page");
      // Full pages (20 rows), so only the window can end the walk.
      const at = page === "1"
        ? "2026-12-12T00:00:00.000Z"
        : "2026-12-10T00:00:00.000Z";
      return {
        body: Array.from({ length: 20 }, () => mrEvent(at, 1)),
        next: String(Number(page) + 1),
      };
    });
    // Two pages per status: the second reaches past the window, so no third.
    expect(calls.filter((c) => c.includes("/events")).length).toBe(4);
    expect(calls.some((c) => c.includes("page=3"))).toBe(false);
  });

  it("names a hook it could not read instead of calling it clean", async () => {
    const { code, lines } = await run((url) => {
      const p = url.pathname;
      if (p.endsWith("/projects")) {
        return { body: [{ id: 1, path_with_namespace: "g/p" }] };
      }
      if (p.endsWith("/hooks")) {
        return { body: [{ id: 2, url: "https://r.example/hooks/gitlab" }] };
      }
      return { status: 500, body: {} };
    });
    expect(code).toBe(0);
    expect(lines[0]).toMatch(
      /^webhook-deliveries: g\/p hook=2 unread: read client_failure deliveries of hook 2: 500/,
    );
    expect(lines.at(-1)).toContain("unread=1");
  });

  it("fails only when the group cannot be listed", async () => {
    const { code, errors } = await run(() => ({ status: 403, body: {} }));
    expect(code).toBe(1);
    expect(errors[0]).toContain("could not list slopkit");
  });
});
