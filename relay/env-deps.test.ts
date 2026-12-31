import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultListChangeFiles,
  defaultListDraftTasks,
  defaultPromptOperator,
  defaultReadFileAtRef,
  defaultSyncPushFromRef,
  makeTrigger,
  resolveClient,
} from "./env-deps.ts";
import type { RelayEvent } from "./observability.ts";

const PLAN = [
  "---",
  "title: New title",
  "mr_iid: 4",
  "---",
  "new body",
  "",
].join("\n");

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function recordEvent(event: Omit<RelayEvent, "at"> & { at?: string }): RelayEvent {
  return { ...event, at: event.at ?? "2026-12-17T00:00:00Z" };
}

describe("defaultSyncPushFromRef", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("preserves target draft state through the real push-sync binding", async () => {
    const writes: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = (init.method ?? "GET").toUpperCase();
      if (url.includes("/repository/compare")) {
        return Promise.resolve(
          json({
            diffs: [{
              old_path: ".slopkit/plans/tasks/t/plan.md",
              new_path: ".slopkit/plans/tasks/t/plan.md",
            }],
          }),
        );
      }
      if (url.includes("/repository/tree")) {
        return Promise.resolve(
          json(
            url.includes(".slopkit%2Fplans")
              ? [{ path: ".slopkit/plans/tasks/t/plan.md", type: "blob" }]
              : [],
          ),
        );
      }
      if (url.includes("/repository/files/")) {
        return Promise.resolve(
          json({
            content: Buffer.from(PLAN).toString("base64"),
            encoding: "base64",
          }),
        );
      }
      if (method === "GET" && url.endsWith("/merge_requests/4")) {
        return Promise.resolve(
          json({
            iid: 4,
            title: "Draft: Old title",
            description: "old body",
            draft: true,
            state: "opened",
          }),
        );
      }
      if (method === "PUT" && url.endsWith("/merge_requests/4")) {
        writes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Promise.resolve(json({ iid: 4 }));
      }
      return Promise.resolve(new Response("unexpected", { status: 404 }));
    });

    await defaultSyncPushFromRef(
      {
        projectId: "102",
        sha: "abc123",
        previousSha: "def456",
        recordEvent,
      },
      { GITLAB_TOKEN: "token", GITLAB_HOST: "gitlab.example" },
    );

    expect(writes).toEqual([
      { title: "Draft: New title" },
    ]);
  });

  it("reports duplicate and closed buckets in the summary line and event", async () => {
    const events: RelayEvent[] = [];
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = (init.method ?? "GET").toUpperCase();
      if (url.includes("/repository/compare")) {
        return Promise.resolve(
          json({
            diffs: [
              {
                old_path: ".slopkit/specs/demo/SPEC.md",
                new_path: ".slopkit/specs/demo/SPEC.md",
              },
              {
                old_path: ".slopkit/plans/tasks/demo/plan.md",
                new_path: ".slopkit/plans/tasks/demo/plan.md",
              },
              {
                old_path: ".slopkit/plans/tasks/closed/plan.md",
                new_path: ".slopkit/plans/tasks/closed/plan.md",
              },
            ],
          }),
        );
      }
      if (url.includes("/repository/tree")) {
        if (url.includes(".slopkit%2Fspecs")) {
          return Promise.resolve(json([
            { path: ".slopkit/specs/demo/SPEC.md", type: "blob" },
          ]));
        }
        return Promise.resolve(json([
          { path: ".slopkit/plans/tasks/demo/plan.md", type: "blob" },
          { path: ".slopkit/plans/tasks/closed/plan.md", type: "blob" },
        ]));
      }
      if (url.includes("/repository/files/")) {
        let content = "";
        if (url.includes("SPEC.md")) {
          content = "---\ntitle: Demo\nmr_iid: 4\n---\n\nspec\n";
        } else if (url.includes("tasks%2Fdemo")) {
          content = "---\ntitle: Demo\nmr_iid: 4\n---\n\nplan\n";
        } else {
          content = "---\ntitle: Closed\nmr_iid: 5\n---\n\nclosed\n";
        }
        return Promise.resolve(
          json({ content: Buffer.from(content).toString("base64"), encoding: "base64" }),
        );
      }
      if (method === "GET" && url.endsWith("/merge_requests/5")) {
        return Promise.resolve(json({
          iid: 5,
          title: "Closed",
          description: "closed",
          state: "merged",
        }));
      }
      if (method === "PUT") {
        throw new Error("no write expected");
      }
      return Promise.resolve(new Response("unexpected", { status: 404 }));
    });

    await defaultSyncPushFromRef(
      {
        projectId: "102",
        sha: "abc123",
        previousSha: "def456",
        recordEvent: (event) => {
          const recorded = recordEvent(event);
          events.push(recorded);
          return recorded;
        },
      },
      { GITLAB_TOKEN: "token", GITLAB_HOST: "gitlab.example" },
    );

    const detail =
      "updated=0 unchanged=0 skipped=0 duplicate=1 closed=1 failed=0";
    expect(logs.some((line) => line.includes(detail))).toBe(true);
    expect(events.some((event) => event.detail === detail)).toBe(true);
    expect(logs.some((line) =>
      line.includes(".slopkit/specs/demo/SPEC.md") &&
      line.includes(".slopkit/plans/tasks/demo/plan.md")
    )).toBe(true);
  });

  it("reports an unresolved range reason in the summary line and event", async () => {
    const events: RelayEvent[] = [];
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.stubGlobal("fetch", () => {
      throw new Error("should not fetch without a previous SHA");
    });

    await defaultSyncPushFromRef(
      {
        projectId: "102",
        sha: "abc123",
        previousSha: null,
        recordEvent: (event) => {
          const recorded = recordEvent(event);
          events.push(recorded);
          return recorded;
        },
      },
      { GITLAB_TOKEN: "token", GITLAB_HOST: "gitlab.example" },
    );

    const detail =
      "updated=0 unchanged=0 skipped=0 duplicate=0 closed=0 failed=0 range=no previous SHA";
    expect(logs.some((line) => line.includes(detail))).toBe(true);
    expect(events.some((event) => event.detail === detail)).toBe(true);
  });

  it("reports a deleted branch as an unresolved range without fetching", async () => {
    const events: RelayEvent[] = [];
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.stubGlobal("fetch", () => {
      throw new Error("should not fetch for a deleted branch");
    });

    await defaultSyncPushFromRef(
      {
        projectId: "102",
        sha: null,
        previousSha: "def456",
        recordEvent: (event) => {
          const recorded = recordEvent(event);
          events.push(recorded);
          return recorded;
        },
      },
      { GITLAB_TOKEN: "token", GITLAB_HOST: "gitlab.example" },
    );

    const detail =
      "updated=0 unchanged=0 skipped=0 duplicate=0 closed=0 failed=0 range=deleted ref";
    expect(logs.some((line) => line.includes(detail))).toBe(true);
    expect(events.some((event) => event.detail === detail)).toBe(true);
    expect(events.find((event) => event.detail === detail)?.ok).toBe(true);
  });

  it("marks a failed comparison event not ok", async () => {
    const events: RelayEvent[] = [];
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("Forbidden", { status: 403 })));

    await defaultSyncPushFromRef(
      {
        projectId: "102",
        sha: "abc123",
        previousSha: "def456",
        recordEvent: (event) => {
          const recorded = recordEvent(event);
          events.push(recorded);
          return recorded;
        },
      },
      { GITLAB_TOKEN: "token", GITLAB_HOST: "gitlab.example" },
    );

    const summary = events.find((event) =>
      event.detail?.startsWith("updated=0 unchanged=0 skipped=0 duplicate=0 closed=0 failed=0 range=comparison failed:")
    );
    expect(summary).toBeDefined();
    expect(summary?.ok).toBe(false);
    expect(logs.some((line) => line.includes("range=comparison failed:")))
      .toBe(true);
  });
});

describe("Rig child tokens on the relay's runtime calls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function recordFetch() {
    const calls: Array<{ method: string; path: string; auth: string | null; headers: Headers }> = [];
    vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const headers = new Headers(init.headers);
      const method = (init.method ?? "GET").toUpperCase();
      calls.push({ method, path: url.pathname, auth: headers.get("authorization"), headers });
      if (method === "POST" && url.pathname === "/v1/sessions") {
        const body = JSON.parse(String(init.body)) as { name: string; agent: string };
        return Promise.resolve(json({ id: "s1", ...body, status: "creating" }));
      }
      if (url.pathname.startsWith("/v1/sessions/by-name/")) {
        return Promise.resolve(new Response("{}", { status: 404 }));
      }
      if (method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(json({ ok: true, session: "agency-1-2-developer" }));
    });
    return calls;
  }

  it("sends the role's child token on a trigger, and only the webhook secret without one", async () => {
    const calls = recordFetch();
    const env = {
      RIG_RUNTIME_URL: "https://rig.example",
      KIT_WEBHOOK_TOKEN: "hook",
      RIG_TOKEN_DEVELOPER: "jwt-dev",
    } as NodeJS.ProcessEnv;
    const trigger = makeTrigger(env);
    await trigger({ agent: "agency-developer", sessionName: "agency-1-2-developer", payload: {} });
    await trigger({ agent: "agency-reviewer", sessionName: "agency-1-2-reviewer", payload: {} });
    expect(calls.map((c) => [c.auth, c.headers.get("x-gitlab-token")])).toEqual([
      ["Bearer jwt-dev", "hook"],
      [null, "hook"],
    ]);
  });

  it("routes each call to its role's token, and deletes as the administrator", async () => {
    const calls = recordFetch();
    const client = resolveClient({
      RIG_RUNTIME_URL: "https://rig.example",
      RIG_RUNTIME_TOKEN: "admin",
      RIG_TOKEN_STEWARD: "jwt-steward",
    } as NodeJS.ProcessEnv, {})!;
    const created = await client.create({
      name: "agency-steward-2026-12-19",
      agent: "repo.slopkit.dev/agency-steward:latest",
    });
    await client.getByName("agency-1-2-developer");
    await client.delete(created.id);
    expect(calls.map((c) => `${c.method} ${c.path} ${c.auth}`)).toEqual([
      "POST /v1/sessions Bearer jwt-steward",
      "GET /v1/sessions/by-name/agency-1-2-developer Bearer admin",
      "DELETE /v1/sessions/s1 Bearer admin",
    ]);
  });

  it("has no client without the administrative token or any child token", () => {
    expect(resolveClient({ RIG_RUNTIME_URL: "https://rig.example" } as NodeJS.ProcessEnv, {}))
      .toBeNull();
    expect(
      resolveClient({
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_TOKEN_STEWARD: "jwt",
      } as NodeJS.ProcessEnv, {}),
    ).not.toBeNull();
  });
});

describe("defaultPromptOperator", () => {
  it("hands the operator a fresh control token before a subscription prompt, a turn no wake starts", async () => {
    const order: string[] = [];
    const client = {
      getByName: async (name: string) => (order.push(`get ${name}`), { id: "s1", name, status: "stopped" }),
      resume: async (id: string) => (order.push(`resume ${id}`), { id, name: "agency-operator-c1", status: "running" }),
      prompt: async (s: { id: string }) => void order.push(`prompt ${s.id}`),
    };
    const refreshControlToken = async (_env: NodeJS.ProcessEnv, s: { id: string; name: string }) =>
      void order.push(`refresh ${s.id} ${s.name}`);
    const ok = await defaultPromptOperator(
      { session: "agency-operator-c1", prompt: "pipeline failed" },
      {},
      { client: client as never, refreshControlToken },
    );
    expect(ok).toBe(true);
    expect(order).toEqual(["get agency-operator-c1", "resume s1", "refresh s1 agency-operator-c1", "prompt s1"]);
  });

  it("refreshes nothing for a session that was never created", async () => {
    const refreshControlToken = vi.fn(async () => true);
    const client = { getByName: async () => null };
    expect(await defaultPromptOperator({ session: "agency-operator-x", prompt: "p" }, {}, { client: client as never, refreshControlToken })).toBe(false);
    expect(refreshControlToken).not.toHaveBeenCalled();
  });
});

describe("dependency scan readers", () => {
  const env: NodeJS.ProcessEnv = {
    GITLAB_HOST: "gitlab.example",
    GITLAB_TOKEN: "t",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists open kit::task merge requests carrying status::draft", async () => {
    vi.stubGlobal("fetch", (input: string | URL) => {
      const url = String(input);
      if (url.includes("/merge_requests?") && url.includes("labels=kit%3A%3Atask")) {
        return Promise.resolve(json([
          {
            iid: 21,
            id: 9021,
            title: "Waiting task",
            state: "opened",
            web_url: "https://gitlab.example/g/p/-/merge_requests/21",
            labels: ["kit::task", "status::draft"],
            draft: true,
            source_branch: "plan/waiting",
            target_branch: "main",
            sha: "abc123",
          },
          {
            iid: 22,
            id: 9022,
            title: "Ready task",
            state: "opened",
            labels: ["kit::task", "status::ready"],
            draft: true,
            source_branch: "plan/ready",
            target_branch: "main",
          },
        ]));
      }
      return Promise.resolve(new Response("unexpected", { status: 404 }));
    });
    expect(await defaultListDraftTasks({
      projectId: "42",
      token: "t",
      env,
    })).toEqual([{
      iid: 21,
      id: 9021,
      title: "Waiting task",
      url: "https://gitlab.example/g/p/-/merge_requests/21",
      labels: ["kit::task", "status::draft"],
      headSha: "abc123",
      sourceBranch: "plan/waiting",
    }]);
  });

  it("lists changed paths and drops deleted files", async () => {
    vi.stubGlobal("fetch", (input: string | URL) => {
      const url = String(input);
      if (url.includes("/merge_requests/21/diffs")) {
        return Promise.resolve(json([
          { old_path: "a", new_path: "a", diff: "" },
          { old_path: "b", new_path: "b", diff: "", deleted_file: true },
          { old_path: "old", new_path: "new", diff: "", renamed_file: true },
        ]));
      }
      return Promise.resolve(new Response("unexpected", { status: 404 }));
    });
    expect(await defaultListChangeFiles({
      projectId: "42",
      mrIid: 21,
      token: "t",
      env,
    })).toEqual(["a", "new"]);
  });

  it("reads a file's text at a ref", async () => {
    vi.stubGlobal("fetch", (input: string | URL) => {
      const url = String(input);
      if (
        url.includes(
          "/repository/files/.slopkit%2Fplans%2Ftasks%2Ftask-21%2Fplan.md",
        ) && url.includes("ref=abc123")
      ) {
        return Promise.resolve(json({
          content: Buffer.from("---\nblocked_by: 12\n---\n").toString("base64"),
          encoding: "base64",
        }));
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });
    const text = await defaultReadFileAtRef({
      projectId: "42",
      path: ".slopkit/plans/tasks/task-21/plan.md",
      ref: "abc123",
      token: "t",
      env,
    });
    expect(text).toContain("blocked_by: 12");
  });
});
