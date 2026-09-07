import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CreateSessionInput,
  RuntimeSession,
} from "@slopkit/runtime-client";
import {
  consumeColdStartHint,
  markColdStartHint,
} from "../src/relay/cold-start.ts";
import {
  createRelayHandler,
  hasKitOrStatusLabelChange,
  isOnlyNextLabelChange,
  mapWebhookToTriggerVars,
  projectFromWebhook,
  type RelayDeps,
} from "./server.ts";
import type { RuntimeApi } from "./dispatch.ts";

function session(
  partial: Partial<RuntimeSession> & Pick<RuntimeSession, "id" | "name">,
): RuntimeSession {
  return {
    agent: "repo.slopkit.dev/agency-developer:latest",
    status: "running",
    ...partial,
  };
}

function mockRuntimeClient(existing: RuntimeSession[] = []): {
  client: RuntimeApi;
  created: CreateSessionInput[];
  prompted: Array<{ id: string; prompt: string }>;
  deleted: string[];
  getByName: string[];
  listCalls: number;
  order: string[];
} {
  const byName = new Map(
    existing.filter((s) => s.name).map((s) => [s.name as string, s]),
  );
  const created: CreateSessionInput[] = [];
  const prompted: Array<{ id: string; prompt: string }> = [];
  const deleted: string[] = [];
  const getByName: string[] = [];
  const order: string[] = [];
  const counters = { listCalls: 0 };

  const client = {
    async getByName(name: string) {
      getByName.push(name);
      order.push("getByName");
      return byName.get(name) ?? null;
    },
    async list() {
      counters.listCalls += 1;
      order.push("list");
      return [...byName.values()];
    },
    async create(input: CreateSessionInput) {
      created.push(input);
      order.push("create");
      const next = session({
        id: `sess-${created.length}`,
        name: input.name,
        agent: input.agent,
        status: "running",
      });
      if (input.name) byName.set(input.name, next);
      return next;
    },
    async prompt(s: RuntimeSession, prompt: string) {
      prompted.push({ id: s.id, prompt });
      order.push("prompt");
    },
    async delete(id: string) {
      deleted.push(id);
      order.push("delete");
      for (const [name, s] of byName) {
        if (s.id === id || name === id) byName.delete(name);
      }
    },
  } as RuntimeApi;

  return {
    client,
    created,
    prompted,
    deleted,
    getByName,
    order,
    get listCalls() {
      return counters.listCalls;
    },
  };
}

function mockReqRes(
  body: unknown,
  method = "POST",
  url = "/hooks/gitlab",
): {
  req: IncomingMessage;
  done: Promise<{ status: number; body: string }>;
  res: ServerResponse;
} {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const req = {
    method,
    url,
    on(event: string, cb: (arg?: Buffer) => void) {
      if (event === "data") {
        queueMicrotask(() => cb(Buffer.from(payload)));
      }
      if (event === "end") {
        queueMicrotask(() => cb());
      }
      return req;
    },
  } as unknown as IncomingMessage;

  let resolveDone!: (v: { status: number; body: string }) => void;
  const done = new Promise<{ status: number; body: string }>((resolve) => {
    resolveDone = resolve;
  });
  const state = { status: 0, body: "" };
  const res = {
    writeHead(status: number) {
      state.status = status;
      return res;
    },
    end(chunk?: string) {
      state.body = chunk ?? "";
      resolveDone({ status: state.status, body: state.body });
      return res;
    },
  } as unknown as ServerResponse;

  return { req, res, done };
}

type HookResult = {
  status: number;
  body: string;
  created: CreateSessionInput[];
  prompted: Array<{ id: string; prompt: string }>;
  deleted: string[];
  getByName: string[];
  listCalls: number;
  order: string[];
};

async function postHook(
  event: unknown,
  deps: RelayDeps = {},
  env: NodeJS.ProcessEnv = {
    GITLAB_TOKEN: "test-token",
    GITLAB_HOST: "gitlab.example",
    RIG_RUNTIME_URL: "https://rig.example",
    RIG_RUNTIME_TOKEN: "rig-token",
  },
): Promise<HookResult> {
  const mock = mockRuntimeClient();
  const handler = createRelayHandler(env, {
    client: mock.client,
    preflight: async (work) => ({
      skip: false,
      message: work.message,
      priorSuccessAt: null,
    }),
    resolveClone: async () => ({
      cloneUrl: "https://gitlab.example/g/p.git",
      branch: "main",
    }),
    fetchPreviousNoteAuthor: async () => null,
    ...deps,
  });
  const { req, res, done } = mockReqRes(event);
  void handler(req, res);
  const result = await done;
  return { ...result, ...mock };
}

describe("createRelayHandler — health", () => {
  it("returns ok with RELAY_GIT_COMMIT when set", async () => {
    const handler = createRelayHandler(
      { RELAY_GIT_COMMIT: "abc123def" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/health");
    void handler(req, res);
    const result = await done;
    expect(result.status).toBe(200);
    expect(result.body).toBe("ok abc123def\n");
  });

  it("returns plain ok when commit unset", async () => {
    const handler = createRelayHandler({}, {});
    const { req, res, done } = mockReqRes("", "GET", "/health");
    void handler(req, res);
    const result = await done;
    expect(result.status).toBe(200);
    expect(result.body).toBe("ok\n");
  });

  it("GET / serves the HTML dashboard", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/");
    void handler(req, res);
    const result = await done;
    expect(result.status).toBe(200);
    expect(result.body).toContain("kit-relay");
    expect(result.body).toContain("Sessions");
    expect(result.body).toContain("Recent events");
    expect(result.body).toContain("/api/state");
  });

  it("GET /api/state returns JSON snapshot", async () => {
    const {
      createRelayObservability,
      setRelayObservability,
    } = await import("./observability.ts");
    const obs = createRelayObservability();
    setRelayObservability(obs);
    obs.recordEvent({
      kind: "dispatch",
      action: "create",
      sessionName: "agency-1-2-scaffolder",
      sessionId: "s1",
      ok: true,
    });
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/api/state");
    void handler(req, res);
    const result = await done;
    expect(result.status).toBe(200);
    const body = JSON.parse(result.body) as {
      runtimeUrl: string;
      sessions: Array<{ name: string }>;
    };
    expect(body.runtimeUrl).toBe("https://rig.example");
    expect(body.sessions.map((s) => s.name)).toContain(
      "agency-1-2-scaffolder",
    );
  });
});

describe("mapWebhookToTriggerVars", () => {
  it("maps issue open for sync pipeline", () => {
    const vars = mapWebhookToTriggerVars({
      object_kind: "issue",
      object_attributes: { action: "open", iid: 9 },
    });
    expect(vars).toEqual({
      KIT_EVENT: "issue",
      KIT_ACTION: "open",
      KIT_IID: "9",
      KIT_MESSAGE: "Sync issue #9 (open)",
    });
  });

  it("maps issue notes for sync; ignores MR notes (dispatch path)", () => {
    expect(
      mapWebhookToTriggerVars({
        object_kind: "note",
        user: { username: "alice" },
        object_attributes: { id: 1, note: "sync me" },
        issue: { iid: 2 },
      }),
    ).toMatchObject({ KIT_EVENT: "note", KIT_IID: "2" });

    expect(
      mapWebhookToTriggerVars({
        object_kind: "note",
        user: { username: "alice" },
        object_attributes: { id: 1, note: "please deepen auth" },
        merge_request: { iid: 3, id: 99 },
      }),
    ).toBeNull();
  });

  it("ignores bot notes", () => {
    expect(
      mapWebhookToTriggerVars({
        object_kind: "note",
        user: { username: "group_158_bot_abc" },
        object_attributes: { id: 1, note: "agent reply" },
        issue: { iid: 3 },
      }),
    ).toBeNull();
  });

  it("ignores unknown events", () => {
    expect(mapWebhookToTriggerVars({ object_kind: "pipeline" })).toBeNull();
  });
});

describe("isOnlyNextLabelChange / hasKitOrStatusLabelChange", () => {
  it("detects next:: add/remove only", () => {
    expect(
      isOnlyNextLabelChange({
        changes: {
          labels: {
            previous: [{ title: "kit::task" }, { title: "next::developer" }],
            current: [{ title: "kit::task" }],
          },
        },
      }),
    ).toBe(true);
  });

  it("is false when status also changes", () => {
    expect(
      isOnlyNextLabelChange({
        changes: {
          labels: {
            previous: [{ title: "status::ready" }],
            current: [
              { title: "status::ready-for-review" },
              { title: "next::reviewer" },
            ],
          },
        },
      }),
    ).toBe(false);
  });

  it("detects status:: changes", () => {
    expect(
      hasKitOrStatusLabelChange({
        changes: {
          labels: {
            previous: [{ title: "status::ready" }],
            current: [{ title: "status::ready-for-review" }],
          },
        },
      }),
    ).toBe(true);
  });

  it("is false for next::-only deltas", () => {
    expect(
      hasKitOrStatusLabelChange({
        changes: {
          labels: {
            previous: [{ title: "kit::task" }],
            current: [{ title: "kit::task" }, { title: "next::planner" }],
          },
        },
      }),
    ).toBe(false);
  });
});

describe("projectFromWebhook", () => {
  it("reads project id and default branch", () => {
    expect(
      projectFromWebhook({
        project: { id: 317, default_branch: "main" },
      }),
    ).toMatchObject({ id: "317", defaultBranch: "main" });
  });

  it("reads path_with_namespace and namespace for kit-memory", () => {
    expect(
      projectFromWebhook({
        project: {
          id: 391,
          path_with_namespace: "slopkit/child-app",
          namespace: "slopkit",
        },
      }),
    ).toEqual({
      id: "391",
      defaultBranch: "main",
      pathWithNamespace: "slopkit/child-app",
      namespace: "slopkit",
    });
  });
});

describe("createRelayHandler — Rig dispatch", () => {
  const project = { id: 42, default_branch: "main" };

  it("creates sessions for human MR notes; no pipeline create", async () => {
    const createProjectPipeline = vi.fn(async () =>
      new Response("{}", { status: 201 })
    );
    const fetchPreviousNoteAuthor = vi.fn(async () => "kit-planner");
    const { status, created } = await postHook(
      {
        object_kind: "note",
        user: { username: "alice" },
        project,
        object_attributes: { id: 10, note: "please deepen @kit-developer" },
        merge_request: {
          id: 1001,
          iid: 3,
          labels: ["kit::task", "status::ready"],
        },
      },
      { createProjectPipeline, fetchPreviousNoteAuthor },
    );
    expect(status).toBe(204);
    expect(createProjectPipeline).not.toHaveBeenCalled();
    expect(fetchPreviousNoteAuthor).toHaveBeenCalled();
    expect(created.map((c) => c.name)).toEqual([
      "agency-42-3-developer",
      "agency-42-3-planner",
    ]);
    expect(created.every((c) => c.work?.prompt === "please deepen @kit-developer"))
      .toBe(true);
  });

  it("ignores kit-* agent notes", async () => {
    const { status, created, getByName } = await postHook({
      object_kind: "note",
      user: { username: "kit-developer" },
      project,
      object_attributes: { id: 11, note: "done" },
      merge_request: {
        id: 1001,
        iid: 3,
        labels: ["kit::task", "status::ready"],
      },
    });
    expect(status).toBe(204);
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
  });

  it("dispatches state role only on kit/status label update", async () => {
    const { status, created } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "update",
        id: 1002,
        iid: 4,
        labels: [
          { title: "kit::task" },
          { title: "status::ready-for-review" },
        ],
      },
      changes: {
        labels: {
          previous: [
            { title: "kit::task" },
            { title: "status::ready" },
          ],
          current: [
            { title: "kit::task" },
            { title: "status::ready-for-review" },
          ],
        },
      },
    });
    expect(status).toBe(204);
    expect(created).toHaveLength(1);
    expect(created[0]?.name).toBe("agency-42-4-reviewer");
    expect(created[0]?.work?.prompt).toContain("kit/status labels updated");
  });

  it("ignores next::-only label updates", async () => {
    const { created, getByName, listCalls } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "update",
        id: 1002,
        iid: 4,
        labels: [{ title: "kit::spec" }, { title: "next::scaffolder" }],
      },
      changes: {
        labels: {
          previous: [{ title: "kit::spec" }],
          current: [
            { title: "kit::spec" },
            { title: "next::scaffolder" },
          ],
        },
      },
    });
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
    expect(listCalls).toBe(0);
  });

  it("on kit::spec merge wipes then creates scaffolder split", async () => {
    const { created, listCalls, order } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "merge",
        id: 2001,
        iid: 8,
        labels: [{ title: "kit::spec" }, { title: "status::draft" }],
      },
    });
    expect(listCalls).toBe(1);
    expect(created).toHaveLength(1);
    expect(created[0]?.name).toBe("agency-42-8-scaffolder");
    expect(created[0]?.work?.prompt).toContain("spec_split_to_plans");
    expect(created[0]?.work?.prompt).toContain("kit::spec");
    expect(order.indexOf("list")).toBeLessThan(order.indexOf("create"));
  });

  it("on kit::epic merge wipes then creates epic-split", async () => {
    const { created } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "merge",
        id: 2002,
        iid: 9,
        title: "Auth epic",
        labels: [{ title: "kit::epic" }, { title: "status::draft" }],
      },
    });
    expect(created).toHaveLength(1);
    expect(created[0]?.name).toBe("agency-42-9-scaffolder");
    expect(created[0]?.work?.prompt).toContain("kit::epic");
    expect(created[0]?.work?.prompt).toContain(".kit-split-epic-mr-9");
  });

  it("on merge without spec/epic wipes only", async () => {
    const { created, listCalls, getByName } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "merge",
        id: 2003,
        iid: 10,
        labels: [{ title: "kit::task" }],
      },
    });
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
    expect(listCalls).toBe(1);
  });

  it("on MR close wipes sessions", async () => {
    const { created, listCalls, getByName } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "close",
        id: 2004,
        iid: 11,
        labels: [{ title: "kit::task" }],
      },
    });
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
    expect(listCalls).toBe(1);
  });

  it("on MR reopen marks cold-start hint; does not call Rig", async () => {
    const mark = vi.fn((projectId: string, mrIid: number) => {
      markColdStartHint(projectId, mrIid);
    });
    const { status, created, getByName, listCalls } = await postHook(
      {
        object_kind: "merge_request",
        project,
        object_attributes: {
          action: "reopen",
          id: 2005,
          iid: 12,
          labels: [{ title: "kit::task" }],
        },
      },
      { markColdStartHint: mark },
    );
    expect(status).toBe(204);
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
    expect(listCalls).toBe(0);
    expect(mark).toHaveBeenCalledWith("42", 12);
    expect(consumeColdStartHint("42", 12)).toBe(true);
  });

  it("ignores MR open", async () => {
    const { created, getByName, listCalls } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "open",
        id: 2006,
        iid: 13,
        labels: [{ title: "kit::spec" }],
      },
    });
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
    expect(listCalls).toBe(0);
  });

  it("issue events still create a sync pipeline", async () => {
    const createProjectPipeline = vi.fn(async () =>
      new Response('{"id":1}', { status: 201 })
    );
    const { status, body, created, getByName } = await postHook(
      {
        object_kind: "issue",
        project,
        object_attributes: { action: "open", iid: 9 },
      },
      { createProjectPipeline },
    );
    expect(status).toBe(201);
    expect(body).toContain('"id":1');
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
    expect(createProjectPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "42",
        variables: expect.objectContaining({ KIT_EVENT: "issue" }),
      }),
    );
  });

  it("returns 500 when Rig env is missing", async () => {
    const handler = createRelayHandler({
      GITLAB_TOKEN: "test-token",
      GITLAB_HOST: "gitlab.example",
    });
    const { req, res, done } = mockReqRes({
      object_kind: "note",
      user: { username: "alice" },
      project,
      object_attributes: { id: 10, note: "hi" },
      merge_request: {
        id: 1001,
        iid: 3,
        labels: ["kit::task", "status::ready"],
      },
    });
    void handler(req, res);
    const result = await done;
    expect(result.status).toBe(500);
    expect(result.body).toContain("RIG_RUNTIME_URL");
  });

  it("returns 500 when Rig create/prompt fails", async () => {
    const client = mockRuntimeClient().client;
    client.getByName = async () => {
      throw new Error("rig down");
    };
    const { status, body } = await postHook(
      {
        object_kind: "note",
        user: { username: "alice" },
        project,
        object_attributes: { id: 10, note: "hi" },
        merge_request: {
          id: 1001,
          iid: 3,
          labels: ["kit::task", "status::ready"],
        },
      },
      { client },
    );
    expect(status).toBe(500);
    expect(body).toContain("rig down");
  });

  it("skipped preflight does not call Rig", async () => {
    const preflight = vi.fn(async () => ({
      skip: true as const,
      reason: "already succeeded",
    }));
    const { created, getByName, listCalls, status } = await postHook(
      {
        object_kind: "note",
        user: { username: "alice" },
        project,
        object_attributes: { id: 10, note: "again" },
        merge_request: {
          id: 1001,
          iid: 3,
          labels: ["kit::task", "status::ready"],
        },
      },
      { preflight },
    );
    expect(status).toBe(204);
    expect(preflight).toHaveBeenCalled();
    expect(getByName).toEqual([]);
    expect(created).toEqual([]);
    expect(listCalls).toBe(0);
  });
});

describe("cold-start marker", () => {
  afterEach(() => {
    consumeColdStartHint("7", 3);
  });

  it("mark then consume once", () => {
    markColdStartHint("7", 3);
    expect(consumeColdStartHint("7", 3)).toBe(true);
    expect(consumeColdStartHint("7", 3)).toBe(false);
  });
});
