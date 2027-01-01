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

function label(name: string) {
  return { id: 1, title: name, color: "#ffffff" };
}

/** A refused merge-request update that changed labels, as GitLab logs it. */
function mrLabelEvent(input: {
  at: string;
  iid: number;
  before: string[];
  after: string[];
  id?: number;
  status?: number | string;
}): HookEvent {
  return {
    id: input.id ?? 1,
    created_at: input.at,
    trigger: "merge_request_hooks",
    response_status: input.status ?? 503,
    request_data: {
      object_kind: "merge_request",
      object_attributes: {
        action: "update",
        iid: input.iid,
        labels: input.after.map(label),
      },
      changes: {
        labels: {
          previous: input.before.map(label),
          current: input.after.map(label),
        },
      },
    },
  };
}

/** A refused merge-request description edit: readable update, no label edge. */
function descriptionUpdateEvent(input: {
  at: string;
  iid: number;
  id?: number;
  labels: string[];
}): HookEvent {
  return {
    id: input.id ?? 1,
    created_at: input.at,
    trigger: "merge_request_hooks",
    response_status: 503,
    request_data: {
      object_kind: "merge_request",
      object_attributes: {
        action: "update",
        iid: input.iid,
        labels: input.labels.map(label),
      },
      changes: { updated_at: { previous: "a", current: "b" } },
    },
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

type RouteReply = { status?: number; body: unknown; next?: string };

type Route = (
  url: URL,
  request: { method: string; body: string },
) => RouteReply | Promise<RouteReply>;

type RecordedRequest = {
  url: URL;
  method: string;
  body: string;
  headers: Record<string, string>;
};

function fakeFetch(route: Route) {
  const calls: string[] = [];
  const requests: RecordedRequest[] = [];
  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(
      (init?.headers ?? {}) as Record<string, string>,
    )) {
      headers[key.toLowerCase()] = value;
    }
    calls.push(url.pathname + url.search);
    requests.push({ url, method, body, headers });
    const { status = 200, body: responseBody, next = "" } = await route(url, {
      method,
      body,
    });
    return new Response(JSON.stringify(responseBody), {
      status,
      headers: { "x-next-page": next },
    });
  };
  return { fetchImpl, calls, requests };
}

async function run(
  route: Route,
  env: Record<string, string> = {},
  retry: {
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
  } = {},
) {
  const lines: string[] = [];
  const errors: string[] = [];
  const { fetchImpl, calls, requests } = fakeFetch(route);
  const code = await main({
    args: ["--group", "slopkit"],
    env: {
      GITLAB_TOKEN: "t",
      GITLAB_HOST: "gitlab.example",
      ...env,
    },
    fetchImpl,
    now: NOW,
    log: (l) => lines.push(l),
    logError: (l) => errors.push(l),
    sleep: retry.sleep ?? (async () => {}),
    random: retry.random ?? (() => 0),
  });
  return { code, lines, errors, calls, requests };
}

type NotesFixture = { status?: number; body: unknown } | "throw";

/** The standard two-project fleet: maintenance `slopkit/agency` and `slopkit/mob`. */
function hookRoute(input: {
  projects: Array<{
    id: number;
    path: string;
    hookId: number;
    events: HookEvent[];
  }>;
  notes?: Record<string, NotesFixture>;
  relay?: (body: Record<string, unknown>) => RouteReply;
}): Route {
  return (url, request) => {
    const p = url.pathname;
    if (url.hostname === "relay.example" && p === "/api/redrive") {
      const body = JSON.parse(request.body || "{}") as Record<string, unknown>;
      return input.relay ? input.relay(body) : { body: { outcome: "sent" } };
    }
    if (p.endsWith("/groups/slopkit/projects")) {
      return {
        body: input.projects.map((project) => ({
          id: project.id,
          path_with_namespace: project.path,
        })),
      };
    }
    const hooks = /\/projects\/(\d+)\/hooks$/.exec(p);
    if (hooks) {
      const project = input.projects.find((x) => String(x.id) === hooks[1]);
      return {
        body: project
          ? [{ id: project.hookId, url: "https://relay.example/hooks/gitlab" }]
          : [],
      };
    }
    const events = /\/projects\/(\d+)\/hooks\/(\d+)\/events$/.exec(p);
    if (events) {
      const project = input.projects.find((x) => String(x.id) === events[1]);
      return {
        body: url.searchParams.get("status") === "client_failure"
          ? (project?.events ?? [])
          : [],
      };
    }
    const notes = /\/projects\/(\d+)\/merge_requests\/(\d+)\/notes$/.exec(p);
    if (notes) {
      const fixture = input.notes?.[`${notes[1]}:${notes[2]}`];
      if (fixture === "throw") throw new Error("notes upstream failed");
      if (fixture) return { status: fixture.status ?? 200, body: fixture.body };
      return { body: [] };
    }
    throw new Error(`unexpected ${p}`);
  };
}

const REDRIVE_ENV = {
  CI_PROJECT_ID: "102",
  KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
  KIT_WEBHOOK_TOKEN: "hook-secret",
};

const ONE_EDGE = {
  before: ["kit::task", "status::in-progress"],
  after: ["kit::task", "status::ready-for-review"],
};

function note(
  id: number,
  username: string,
  at: string,
  body = "work done",
) {
  return {
    id,
    body,
    system: false,
    created_at: at,
    author: { username },
  };
}

function relayRequests(requests: RecordedRequest[]): RecordedRequest[] {
  return requests.filter((r) => r.url.pathname === "/api/redrive");
}

function notesRequests(requests: RecordedRequest[]): RecordedRequest[] {
  return requests.filter((r) => r.url.pathname.endsWith("/notes"));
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
      "webhook-deliveries: projects=2 shared=0 hooks=2 refused=1 in 1 project(s)" +
      " since=2026-12-11T09:00:00Z unread=0",
    ]);
    expect(calls.some((c) => c.includes("/hooks/9/"))).toBe(false);
  });

  it("stops paging a hook once its deliveries are older than the window", async () => {
    const { calls } = await run((url) => {
      const p = url.pathname;
      if (p.endsWith("/projects")) {
        return { body: [{ id: 1, path_with_namespace: "slopkit/p" }] };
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
        return { body: [{ id: 1, path_with_namespace: "slopkit/p" }] };
      }
      if (p.endsWith("/hooks")) {
        return { body: [{ id: 2, url: "https://r.example/hooks/gitlab" }] };
      }
      return { status: 500, body: {} };
    });
    expect(code).toBe(0);
    expect(lines[0]).toMatch(
      /^webhook-deliveries: slopkit\/p hook=2 unread: read client_failure deliveries of hook 2: 500/,
    );
    expect(lines.at(-1)).toContain("unread=1");
  });

  it("fails only when the group cannot be listed", async () => {
    const { code, errors } = await run(() => ({ status: 403, body: {} }));
    expect(code).toBe(1);
    expect(errors[0]).toContain("could not list slopkit");
  });

  it("drives a refused label edge in another project once and names the outcome", async () => {
    const event = mrLabelEvent({
      at: "2026-12-12T07:00:00Z",
      iid: 12,
      id: 85531,
      ...ONE_EDGE,
    });
    const { code, lines, requests } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        { id: 1005, path: "slopkit/mob", hookId: 672, events: [event] },
      ],
    }), REDRIVE_ENV);
    expect(code).toBe(0);
    const redrives = relayRequests(requests);
    expect(redrives).toHaveLength(1);
    expect(redrives[0].method).toBe("POST");
    expect(redrives[0].headers["x-gitlab-token"]).toBe("hook-secret");
    expect(JSON.parse(redrives[0].body)).toEqual({
      projectId: "1005",
      mrIid: 12,
      role: "reviewer",
    });
    expect(lines).toEqual([
      "webhook-deliveries: slopkit/mob hook=672 refused=1 (503 x1)" +
        " kinds=merge_request_hooks x1 newest=2026-12-12T07:00:00Z mr=!12",
      "webhook-redrive: slopkit/mob mr=!12 role=reviewer event=85531 sent",
      "webhook-deliveries: projects=2 shared=0 hooks=2 refused=1 in 1 project(s)" +
        " since=2026-12-11T09:00:00Z unread=0",
    ]);
    expect(lines.join("\n")).not.toContain("hook-secret");
  });

  it("names every skip reason and sends nothing for them", async () => {
    const events = [
      mrLabelEvent({
        at: "2026-12-12T07:05:00Z",
        iid: 21,
        id: 101,
        before: ["kit::task", "status::draft"],
        after: ["kit::task", "status::draft"],
      }),
      descriptionUpdateEvent({
        at: "2026-12-12T07:04:00Z",
        iid: 22,
        id: 102,
        labels: ["kit::task", "status::ready"],
      }),
      mrLabelEvent({
        at: "2026-12-12T07:03:00Z",
        iid: 23,
        id: 103,
        before: ["kit::spec", "status::draft"],
        after: ["kit::spec", "status::ready"],
      }),
      mrLabelEvent({
        at: "2026-12-12T07:02:00Z",
        iid: 24,
        id: 104,
        before: ["kit::task", "status::ready"],
        after: ["kit::task", "status::ready-for-review", "human::question"],
      }),
      mrLabelEvent({
        at: "2026-12-12T07:01:00Z",
        iid: 25,
        id: 105,
        before: ["kit::task", "status::ready"],
        after: ["kit::task", "status::blocked"],
      }),
      {
        id: 106,
        created_at: "2026-12-12T07:00:00Z",
        trigger: "pipeline_hooks",
        response_status: 503,
        request_data: {
          object_kind: "pipeline",
          merge_request: { iid: 26 },
        },
      },
    ];
    const { code, lines, requests } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        { id: 1005, path: "slopkit/mob", hookId: 672, events },
      ],
    }), REDRIVE_ENV);
    expect(code).toBe(0);
    const candidates = lines.filter((l) => l.startsWith("webhook-redrive:"));
    expect(candidates).toEqual([
      // The first event's labels did not change, so it is a no-edge skip too.
      "webhook-redrive: slopkit/mob mr=!21 role=- event=101 skipped: no kit/status label change",
      "webhook-redrive: slopkit/mob mr=!22 role=- event=102 skipped: no kit/status label change",
      "webhook-redrive: slopkit/mob mr=!23 role=- event=103 skipped: no role",
      "webhook-redrive: slopkit/mob mr=!24 role=reviewer event=104 skipped: human::question",
      "webhook-redrive: slopkit/mob mr=!25 role=- event=105 skipped: status::blocked",
    ]);
    expect(relayRequests(requests)).toHaveLength(0);
    expect(notesRequests(requests)).toHaveLength(0);
    expect(lines.at(-1)).toContain("refused=6 in 1 project(s)");
  });

  it("leaves the maintenance project's candidates to stalled-merges", async () => {
    const event = mrLabelEvent({
      at: "2026-12-12T07:00:00Z",
      iid: 31,
      id: 201,
      before: ["kit::task", "status::in-progress"],
      after: ["kit::task", "status::ready"],
    });
    const { code, lines, requests } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [event] },
        { id: 1005, path: "slopkit/mob", hookId: 672, events: [] },
      ],
    }), REDRIVE_ENV);
    expect(code).toBe(0);
    expect(lines).toContain(
      "webhook-redrive: slopkit/agency mr=!31 role=developer event=201" +
        " skipped: left to stalled-merges",
    );
    expect(relayRequests(requests)).toHaveLength(0);
    expect(notesRequests(requests)).toHaveLength(0);
  });

  it("drives nothing when the maintenance project id is not in the group", async () => {
    const event = mrLabelEvent({
      at: "2026-12-12T07:00:00Z",
      iid: 32,
      id: 202,
      ...ONE_EDGE,
    });
    const route = hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        { id: 1005, path: "slopkit/mob", hookId: 672, events: [event] },
      ],
    });
    const { code, lines, requests } = await run(route, {
      ...REDRIVE_ENV,
      CI_PROJECT_ID: "999",
    });
    expect(code).toBe(0);
    expect(lines).toContain(
      "webhook-redrive: cannot tell which project is its own" +
        " (CI_PROJECT_ID 999 not in group listing)",
    );
    expect(relayRequests(requests)).toHaveLength(0);
    expect(notesRequests(requests)).toHaveLength(0);

    // A quiet night says nothing new, even with an unidentifiable project id.
    const quiet = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        { id: 1005, path: "slopkit/mob", hookId: 672, events: [] },
      ],
    }), { ...REDRIVE_ENV, CI_PROJECT_ID: "999" });
    expect(quiet.lines.some((l) => l.startsWith("webhook-redrive:"))).toBe(false);
    expect(quiet.lines.at(-1)).toContain("refused=0");
  });

  it("skips a role that already reported, but not another role or a relay failure note", async () => {
    const edge = (iid: number, id: number, at: string) =>
      mrLabelEvent({
        at,
        iid,
        id,
        before: ["kit::task", "status::in-progress"],
        after: ["kit::task", "status::ready"],
      });
    const { code, lines, requests } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        {
          id: 1005,
          path: "slopkit/mob",
          hookId: 672,
          events: [
            edge(41, 301, "2026-12-12T07:03:00Z"),
            edge(42, 302, "2026-12-12T07:02:00Z"),
            edge(43, 303, "2026-12-12T07:01:00Z"),
          ],
        },
      ],
      notes: {
        "1005:41": {
          body: [note(1, "bot-developer", "2026-12-12T07:05:00Z")],
        },
        "1005:42": {
          body: [note(2, "bot-reviewer", "2026-12-12T07:05:00Z")],
        },
        "1005:43": {
          body: [
            note(
              3,
              "bot-developer",
              "2026-12-12T07:05:00Z",
              "Dispatch to developer failed: runtime 500",
            ),
          ],
        },
      },
    }), REDRIVE_ENV);
    expect(code).toBe(0);
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!41 role=developer event=301" +
        " skipped: role already reported",
    );
    const sent = relayRequests(requests)
      .map((r) => JSON.parse(r.body).mrIid)
      .sort((a, b) => a - b);
    expect(sent).toEqual([42, 43]);
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!42 role=developer event=302 sent",
    );
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!43 role=developer event=303 sent",
    );
  });

  it("names unreadable notes as a skip and still decides the rest", async () => {
    const edge = (iid: number, id: number, at: string) =>
      mrLabelEvent({
        at,
        iid,
        id,
        ...ONE_EDGE,
      });
    const { code, lines, requests } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        {
          id: 1005,
          path: "slopkit/mob",
          hookId: 672,
          events: [
            edge(51, 351, "2026-12-12T07:02:00Z"),
            edge(52, 352, "2026-12-12T07:01:00Z"),
          ],
        },
      ],
      notes: { "1005:51": "throw" },
    }), REDRIVE_ENV);
    expect(code).toBe(0);
    const unreadable = lines.find((l) =>
      l.startsWith("webhook-redrive:") && l.includes("mr=!51")
    );
    expect(unreadable).toMatch(
      /^webhook-redrive: slopkit\/mob mr=!51 role=reviewer event=351 skipped: notes unreadable/,
    );
    expect(relayRequests(requests).map((r) => JSON.parse(r.body).mrIid))
      .toEqual([52]);
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!52 role=reviewer event=352 sent",
    );
  });

  it("collapses duplicate events to the newest and defers past three drives", async () => {
    const edge = (iid: number, id: number, at: string) =>
      mrLabelEvent({
        at,
        iid,
        id,
        ...ONE_EDGE,
      });
    const { code, lines, requests } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        {
          id: 1005,
          path: "slopkit/mob",
          hookId: 672,
          events: [
            edge(61, 401, "2026-12-12T07:20:00Z"),
            edge(62, 402, "2026-12-12T07:10:00Z"),
            edge(63, 403, "2026-12-12T07:00:00Z"),
            edge(64, 404, "2026-12-12T06:50:00Z"),
            edge(61, 405, "2026-12-12T06:40:00Z"),
          ],
        },
      ],
    }), REDRIVE_ENV);
    expect(code).toBe(0);
    expect(relayRequests(requests).map((r) => JSON.parse(r.body).mrIid))
      .toEqual([61, 62, 63]);
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!61 role=reviewer event=401 sent",
    );
    expect(lines.some((l) => l.includes("event=405"))).toBe(false);
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!64 role=reviewer event=404" +
        " deferred: cap of 3 reached",
    );
    expect(relayRequests(requests)).toHaveLength(3);
  });

  it("folds relay reasons to one line, scrubs the token and survives an unreachable relay", async () => {
    const edge = (iid: number, id: number, at: string) =>
      mrLabelEvent({
        at,
        iid,
        id,
        before: ["kit::task", "status::in-progress"],
        after: ["kit::task", "status::ready"],
      });
    const { code, lines, requests } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        {
          id: 1005,
          path: "slopkit/mob",
          hookId: 672,
          events: [
            edge(71, 501, "2026-12-12T07:03:00Z"),
            edge(72, 502, "2026-12-12T07:02:00Z"),
            edge(73, 503, "2026-12-12T07:01:00Z"),
          ],
        },
      ],
      relay: (body) => {
        if (body.mrIid === 71) {
          return {
            status: 409,
            body: {
              outcome: "refused",
              reason: "guard one\nline two hook-secret",
            },
          };
        }
        if (body.mrIid === 72) throw new Error("connect ECONNREFUSED");
        return {
          body: { outcome: "skipped", reason: "session running\nbusy" },
        };
      },
    }), REDRIVE_ENV);
    expect(code).toBe(0);
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!71 role=developer event=501" +
        " refused: guard one line two [redacted]",
    );
    const unreachable = lines.find((l) => l.includes("event=502"));
    expect(unreachable).toMatch(
      /^webhook-redrive: slopkit\/mob mr=!72 role=developer event=502 refused: relay unreachable \(/,
    );
    expect(lines).toContain(
      "webhook-redrive: slopkit/mob mr=!73 role=developer event=503" +
        " skipped: session running busy",
    );
    expect(relayRequests(requests)).toHaveLength(3);
    expect(lines.join("\n")).not.toContain("hook-secret");
    expect(lines.filter((l) => l.includes("event=")).every((l) =>
      !l.includes("\n")
    )).toBe(true);
  });

  it("cannot act when the relay or maintenance project id is missing", async () => {
    const event = mrLabelEvent({
      at: "2026-12-12T07:00:00Z",
      iid: 81,
      id: 601,
      ...ONE_EDGE,
    });
    const cases: Array<{
      env: Record<string, string>;
      missing: string;
    }> = [
      {
        env: {
          CI_PROJECT_ID: "102",
          KIT_WEBHOOK_TOKEN: "hook-secret",
        },
        missing: "KIT_WEBHOOK_URL",
      },
      {
        env: {
          CI_PROJECT_ID: "102",
          KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
        },
        missing: "KIT_WEBHOOK_TOKEN",
      },
      {
        env: {
          KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
          KIT_WEBHOOK_TOKEN: "hook-secret",
        },
        missing: "CI_PROJECT_ID",
      },
    ];
    for (const { env, missing } of cases) {
      const { code, lines, requests } = await run(hookRoute({
        projects: [
          { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
          { id: 1005, path: "slopkit/mob", hookId: 672, events: [event] },
        ],
      }), env);
      expect(code).toBe(0);
      const cannot = lines.find((l) => l.includes("cannot act"));
      expect(cannot, missing).toContain(`webhook-redrive: cannot act`);
      expect(cannot, missing).toContain(missing);
      expect(relayRequests(requests)).toHaveLength(0);
      expect(notesRequests(requests)).toHaveLength(0);
      expect(lines.at(-1)).toContain("refused=1 in 1 project(s)");
      expect(lines.join("\n")).not.toContain("hook-secret");
    }
  });

  it("skips a shared project, names it, counts it and reads no hooks of it", async () => {
    const { code, lines, calls } = await run(hookRoute({
      projects: [
        { id: 102, path: "slopkit/agency", hookId: 47, events: [] },
        { id: 275, path: "wsosnowski/life-butler", hookId: 9, events: [] },
      ],
    }));
    expect(code).toBe(0);
    expect(lines).toEqual([
      "webhook-deliveries: skip shared project=wsosnowski/life-butler" +
      " (not a project of group slopkit)",
      "webhook-deliveries: projects=1 shared=1 hooks=1 refused=0" +
      " in 0 project(s) since=2026-12-11T09:00:00Z unread=0",
    ]);
    expect(calls.some((c) => c.includes("/projects/275/"))).toBe(false);
    expect(calls.find((c) => c.includes("/groups/slopkit/projects")))
      .toContain("with_shared=false");
  });

  it("still counts a group project whose hooks answer 403 as unread", async () => {
    const { code, lines } = await run((url) => {
      if (url.pathname.endsWith("/projects")) {
        return { body: [{ id: 102, path_with_namespace: "slopkit/agency" }] };
      }
      return { status: 403, body: { message: "403 Forbidden" } };
    });
    expect(code).toBe(0);
    expect(lines[0]).toContain("webhook-deliveries: slopkit/agency unread hooks:");
    expect(lines[0]).toContain("403");
    expect(lines.at(-1)).toContain("shared=0");
    expect(lines.at(-1)).toContain("unread=1");
  });
});

describe("report-webhook-deliveries — a transient GitLab read", () => {
  it("fails the job after three attempts on the group listing and reads no project", async () => {
    const waits: number[] = [];
    const { code, lines, errors, calls } = await run(
      () => ({ status: 503, body: {} }),
      {},
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0.5,
      },
    );
    expect(code).toBe(1);
    expect(errors[0]).toContain("could not list slopkit");
    expect(errors[0]).toContain("list slopkit projects");
    expect(errors[0]).toContain("503");
    expect(errors[0]).toContain("(after 3 attempts)");
    expect(calls.filter((c) => c.includes("/groups/slopkit/projects")))
      .toHaveLength(3);
    expect(calls.some((c) => /\/projects\/\d+\//.test(c))).toBe(false);
    expect(lines.filter((l) => l.startsWith("gitlab read retry:")))
      .toHaveLength(2);
    expect(waits).toEqual([2_500, 8_500]);
  });

  it("lets a project read recovered on retry leave the report green with one trace line", async () => {
    const waits: number[] = [];
    let hookReads = 0;
    const { code, lines, calls } = await run(
      (url) => {
        const p = url.pathname;
        if (p.endsWith("/groups/slopkit/projects")) {
          return {
            body: [{ id: 1, path_with_namespace: "slopkit/p" }],
          };
        }
        if (p.endsWith("/projects/1/hooks")) {
          hookReads += 1;
          return hookReads === 1
            ? { status: 503, body: {} }
            : {
              body: [{ id: 2, url: "https://relay.example/hooks/gitlab" }],
            };
        }
        if (p.endsWith("/projects/1/hooks/2/events")) return { body: [] };
        throw new Error(`unexpected ${p}`);
      },
      {},
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0.5,
      },
    );
    expect(code).toBe(0);
    const traces = lines.filter((l) => l.startsWith("gitlab read retry:"));
    expect(traces).toEqual([
      "gitlab read retry: list hooks of 1 attempt 1/3" +
      " failed with 503; waiting 2500ms",
    ]);
    expect(calls.filter((c) => c.includes("/projects/1/hooks?")))
      .toHaveLength(2);
    expect(waits).toEqual([2_500]);
    expect(lines.at(-1)).toContain("hooks=1 refused=0");
    expect(lines.at(-1)).toContain("unread=0");
  });

  it("counts a project unread after three attempts when the outage starts after the listing", async () => {
    const waits: number[] = [];
    const { code, lines, calls } = await run(
      (url) => {
        if (url.pathname.endsWith("/groups/slopkit/projects")) {
          return {
            body: [{ id: 1, path_with_namespace: "slopkit/p" }],
          };
        }
        return { status: 503, body: {} };
      },
      {},
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0.5,
      },
    );
    expect(code).toBe(0);
    expect(lines).toContain(
      "webhook-deliveries: slopkit/p unread hooks: list hooks of 1: 503 {}" +
        " (after 3 attempts)",
    );
    expect(calls.filter((c) => c.includes("/projects/1/hooks?")))
      .toHaveLength(3);
    expect(waits).toEqual([2_500, 8_500]);
    expect(lines.at(-1)).toContain("unread=1");
  });

  it("makes the remaining project reads one attempt after one exhausts its retries", async () => {
    const waits: number[] = [];
    const projects = Array.from({ length: 7 }, (_, i) => ({
      id: i + 1,
      path_with_namespace: `slopkit/p${i + 1}`,
    }));
    const { code, lines, calls } = await run(
      (url) => {
        if (url.pathname.endsWith("/groups/slopkit/projects")) {
          return { body: projects };
        }
        return { status: 503, body: {} };
      },
      {},
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0.5,
      },
    );
    expect(code).toBe(0);
    expect(lines.filter((l) => l.includes(" unread hooks: "))).toHaveLength(7);
    expect(lines.at(-1)).toContain("unread=7");
    const hookCalls = calls.filter((c) => /\/projects\/\d+\/hooks\?/.test(c));
    // Six project reads started at once; the seventh waited for a worker and
    // found the run already exhausted, so it made one attempt.
    expect(hookCalls.filter((c) => c.includes("/projects/7/hooks"))).toHaveLength(1);
    expect(hookCalls.length).toBeLessThan(21);
    expect(hookCalls.length).toBeGreaterThan(7);
    expect(waits.some((ms) => ms === 8_500)).toBe(true);
  });
});
