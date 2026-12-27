import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import {
  createProjectPipeline,
  createRelayHandler,
  fetchPreviousNoteAuthor,
  resetJanitorSweeps,
  type RelayDeps,
} from "./server.ts";
import { defaultRecordSession } from "./env-deps.ts";
import type {
  CreateSessionInputWithEnv,
  RuntimeApi,
} from "./dispatch.ts";
import {
  createRelayObservability,
  setRelayObservability,
} from "./observability.ts";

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
  created: CreateSessionInputWithEnv[];
  prompted: Array<{ id: string; prompt: string }>;
  triggered: Array<import("./dispatch.ts").TriggerInput>;
  deleted: string[];
  resumed: string[];
  getByName: string[];
  listCalls: number;
  order: string[];
} {
  const byName = new Map(
    existing.filter((s) => s.name).map((s) => [s.name as string, s]),
  );
  const created: CreateSessionInputWithEnv[] = [];
  const prompted: Array<{ id: string; prompt: string }> = [];
  const triggered: Array<import("./dispatch.ts").TriggerInput> = [];
  const deleted: string[] = [];
  const resumed: string[] = [];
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
    async create(input: CreateSessionInputWithEnv) {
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
    async resume(id: string) {
      resumed.push(id);
      order.push("resume");
      const found = [...byName.values()].find((s) => s.id === id);
      if (!found) throw new Error(`resume ${id}: not found`);
      const next = { ...found, status: "idle" };
      if (next.name) byName.set(next.name, next);
      return next;
    },
    async trigger(input: import("./dispatch.ts").TriggerInput) {
      triggered.push(input);
      order.push("trigger");
      return { ok: true, status: 202, session: input.sessionName };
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
    triggered,
    deleted,
    resumed,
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
  headers: Record<string, string> = {},
): {
  req: IncomingMessage;
  done: Promise<{ status: number; body: string; headers: Record<string, string> }>;
  res: ServerResponse;
} {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const req = {
    method,
    url,
    headers,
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

  let resolveDone!: (v: {
    status: number;
    body: string;
    headers: Record<string, string>;
  }) => void;
  const done = new Promise<{
    status: number;
    body: string;
    headers: Record<string, string>;
  }>((resolve) => {
    resolveDone = resolve;
  });
  const state = {
    status: 0,
    body: "",
    headers: {} as Record<string, string>,
  };
  const res = {
    headersSent: false,
    writeHead(status: number, headerMap?: Record<string, string>) {
      // Mirror Node: a second writeHead after end() is a real error, not a
      // silent no-op (a matched MR subscription acks in the subscription branch
      // and must not ack again on the agent path).
      if (res.headersSent) {
        throw Object.assign(new Error("Cannot write headers after they are sent"),
          { code: "ERR_HTTP_HEADERS_SENT" });
      }
      state.status = status;
      // Set-Cookie is recorded too, so a test sees exactly what the browser
      // would.
      if (headerMap) state.headers = { ...headerMap };
      return res;
    },
    end(chunk?: string) {
      state.body = chunk ?? "";
      res.headersSent = true;
      resolveDone({
        status: state.status,
        body: state.body,
        headers: state.headers,
      });
      return res;
    },
  } as unknown as ServerResponse & { headersSent: boolean };

  return { req, res, done };
}

// `persisted: null` (not the bare ring, whose `persisted` is undefined) so the
// first handler to run builds its own ring instead of reusing one left behind
// by an earlier file — otherwise a case can pass through another one's lane.
afterEach(() => {
  setRelayObservability(createRelayObservability({ persisted: null }));
  resetJanitorSweeps();
});


describe("createRelayHandler — health", () => {
  it("returns ok with RELAY_GIT_COMMIT when set", async () => {
    const handler = createRelayHandler(
      { RELAY_GIT_COMMIT: "abc123def" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/health");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(200);
    expect(result.body).toBe("ok abc123def\n");
  });

  it("returns plain ok when commit unset", async () => {
    const handler = createRelayHandler({}, {});
    const { req, res, done } = mockReqRes("", "GET", "/health");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(200);
    expect(result.body).toBe("ok\n");
  });

  it("GET / serves the console app shell", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(200);
    // The console owns `/`; the old dashboard moved to `/debug`.
    const body = String(result.body);
    expect(body).toContain("app.js");
    expect(body).not.toContain("Recent events");
  });

  it("gates /api/state behind a console session", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/api/state");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    // It used to be a public JSON snapshot; the console now owns it and the
    // debug page reads it with the session cookie.
    expect(result.status).toBe(401);
  });

  it("gates /debug behind a console session", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/debug");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(401);
  });
});



const START_ENV: NodeJS.ProcessEnv = {
  GITLAB_TOKEN: "relay-token",
  GITLAB_HOST: "gitlab.example",
  RIG_RUNTIME_URL: "https://rig.example",
  RIG_RUNTIME_TOKEN: "rig-token",
  KIT_TOKEN_OPERATOR: "operator-pat",
  DEEPSEEK_API_KEY: "sk-deepseek",
  KIT_WEBHOOK_TOKEN: "hook-token",
};

/** Minimal GitLab fake for the panel's reads, recording the paths it served. */

function fakeGitLab(opts: { fail?: boolean } = {}): {
  read: (path: string) => Promise<unknown>;
  paths: string[];
} {
  const paths: string[] = [];
  const mr47 = {
    iid: 47,
    title: "Add auth",
    web_url: "https://gitlab.example/slopkit/agency/-/merge_requests/47",
    source_branch: "feat/auth",
    labels: ["kit::task"],
    author: { username: "alice" },
  };
  return {
    paths,
    read: async (path) => {
      paths.push(path);
      if (opts.fail) throw new Error("GitLab answered 500");
      switch (path) {
        case "/projects?membership=true&per_page=100&simple=true":
          return [
            { id: 102, path_with_namespace: "slopkit/agency", name: "agency" },
            { id: 7, path_with_namespace: "slopkit/rig", name: "rig" },
          ];
        case "/projects/102":
          return { id: 102, path_with_namespace: "slopkit/agency" };
        case "/projects/102/merge_requests/47":
          return mr47;
        case "/projects/102/merge_requests?state=opened&per_page=20":
          return [mr47];
        default:
          throw new Error("get MR: 404 Not Found");
      }
    },
  };
}

type PanelCall = {
  status: number;
  body: string;
  headers: Record<string, string>;
  created: CreateSessionInputWithEnv[];
  prompted: Array<{ id: string; prompt: string }>;
  deleted: string[];
};

async function callPanel(
  method: string,
  url: string,
  opts: {
    body?: unknown;
    headers?: Record<string, string>;
    env?: NodeJS.ProcessEnv;
    deps?: RelayDeps;
    existing?: RuntimeSession[];
  } = {},
): Promise<PanelCall> {
  const mock = mockRuntimeClient(opts.existing ?? []);
  const handler = createRelayHandler({ ...START_ENV, ...opts.env }, {
    client: mock.client,
    ...opts.deps,
  });
  const { req, res, done } = mockReqRes(
    opts.body ?? "",
    method,
    url,
    opts.headers ?? {},
  );
  const handlerPromise = handler(req, res);
  const result = await done;
  await handlerPromise;
  return { ...result, ...mock };
}

const AUTH = { authorization: "Bearer rig-token" };

describe("createRelayHandler — operator start auth", () => {
  it("answers 401 without a bearer token or cookie", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102" },
    });
    expect(res.status).toBe(401);
    expect(res.created).toEqual([]);
  });

  it("answers 401 for the wrong token", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102" },
      headers: { authorization: "Bearer nope" },
    });
    expect(res.status).toBe(401);
    expect(res.created).toEqual([]);
  });

  it("accepts the console session, with no bearer token", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", conversationId: "c1-102" },
      deps: { consoleSession: async () => ({ username: "alice" }) },
    });
    expect(res.status).toBe(200);
    expect(res.created).toHaveLength(1);
  });

  it("accepts the console session when the relay has no runtime token", async () => {
    // The panel is the human path: a signed-in console does not need the
    // runtime token, which only scripts and tests send.
    const res = await callPanel("GET", "/api/operator/env", {
      env: { RIG_RUNTIME_TOKEN: "" },
      deps: { consoleSession: async () => ({ username: "alice" }) },
    });
    expect(res.status).toBe(200);
  });

  it("fails closed when the relay has no runtime token", async () => {
    const res = await callPanel("GET", "/api/operator/env", {
      env: { RIG_RUNTIME_TOKEN: "" },
      headers: {},
    });
    expect(res.status).toBe(401);
  });
});

describe("createRelayHandler — POST /api/operator/start", () => {
  it("creates a session and answers its name, id and URL", async () => {
    const gitlab = fakeGitLab();
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", mrIid: 47 },
      headers: { ...AUTH, accept: "application/json" },
      deps: { gitlabRead: gitlab.read },
    });
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body) as Record<string, string>;
    expect(body.action).toBe("create");
    expect(body.name).toBe("agency-operator-47-102");
    expect(body.id).toBe("sess-1");
    expect(body.sessionUrl).toBe(
      "https://rig.example/sessions/agency-operator-47-102",
    );
    expect(res.created[0]?.env).toMatchObject({
      CI_PROJECT_ID: "102",
      CI_MERGE_REQUEST_IID: "47",
    });
    // The two reads that prove the MR belongs to the project; nothing more.
    expect(gitlab.paths).toEqual([
      "/projects/102",
      "/projects/102/merge_requests/47",
    ]);
  });

  it("rejects a non-numeric projectId with 400 and no runtime call", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "slopkit/agency" },
      headers: AUTH,
    });
    expect(res.status).toBe(400);
    expect(res.created).toEqual([]);
    expect(res.prompted).toEqual([]);
  });

  it("rejects a non-positive MR iid", async () => {
    for (const mrIid of ["-3", "0", "abc"]) {
      const res = await callPanel("POST", "/api/operator/start", {
        body: { projectId: "102", mrIid },
        headers: AUTH,
      });
      expect(res.status).toBe(400);
    }
  });

  it("rejects a conversation id a session name cannot carry", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", conversationId: "bad id/with slash" },
      headers: AUTH,
    });
    expect(res.status).toBe(400);
    expect(res.created).toEqual([]);
  });

  it("rejects an MR that does not belong to the project, touching no session", async () => {
    const gitlab = fakeGitLab();
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", mrIid: 999 },
      headers: AUTH,
      deps: { gitlabRead: gitlab.read },
    });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({
      error: expect.stringContaining("does not belong to project 102"),
    });
    expect(res.created).toEqual([]);
    expect(res.prompted).toEqual([]);
    expect(res.deleted).toEqual([]);
  });

  it("rejects a non-object body", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: "[]",
      headers: { ...AUTH, "content-type": "application/json" },
    });
    expect(res.status).toBe(400);
  });

  it("caps the opening message", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", prompt: "x".repeat(8001) },
      headers: AUTH,
    });
    expect(res.status).toBe(400);
    expect(res.created).toEqual([]);
  });

  it("answers 502, not 500, when the runtime refuses the create", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", conversationId: "c1-102" },
      headers: AUTH,
      deps: {
        client: {
          ...mockRuntimeClient().client,
          create: async () => {
            throw new Error("runtime rejected the create");
          },
        } as RuntimeApi,
      },
    });
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body)).toMatchObject({
      error: expect.stringContaining("runtime rejected the create"),
    });
  });

  it("answers 502 when the runtime is not configured, never 500", async () => {
    const handler = createRelayHandler(
      { ...START_ENV, RIG_RUNTIME_URL: "" } as NodeJS.ProcessEnv,
      {},
    );
    const { req, res, done } = mockReqRes(
      { projectId: "102", conversationId: "c1-102" },
      "POST",
      "/api/operator/start",
      AUTH,
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(502);
    expect(JSON.parse(result.body)).toMatchObject({
      error: expect.stringContaining("not configured"),
    });
  });

  it("prompts a live session instead of creating a second one", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", mrIid: 47 },
      headers: { ...AUTH, accept: "application/json" },
      deps: { gitlabRead: fakeGitLab().read },
      existing: [
        session({
          id: "sess-live",
          name: "agency-operator-47-102",
          status: "idle",
        }),
      ],
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({
      action: "prompt",
      id: "sess-live",
    });
    expect(res.created).toEqual([]);
    expect(res.prompted.map((p) => p.id)).toEqual(["sess-live"]);
  });

  it("answers an HTML page for a form POST that asks for HTML", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", conversationId: "c1-102" },
      headers: { ...AUTH, accept: "text/html" },
    });
    expect(res.status).toBe(200);
    expect(res.body).toContain("<!DOCTYPE html>");
    expect(res.body).toContain("agency-operator-c1-102");
  });
});

describe("createRelayHandler — operator list and readiness routes", () => {
  it("trims the project list", async () => {
    const gitlab = fakeGitLab();
    const res = await callPanel("GET", "/api/operator/projects", {
      headers: AUTH,
      deps: { gitlabRead: gitlab.read },
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      projects: [
        { id: "102", path: "slopkit/agency", name: "agency" },
        { id: "7", path: "slopkit/rig", name: "rig" },
      ],
    });
  });

  it("reuses the project cache inside the TTL", async () => {
    const gitlab = fakeGitLab();
    let now = 1_000;
    const deps: RelayDeps = { gitlabRead: gitlab.read, now: () => now };
    await callPanel("GET", "/api/operator/projects", { headers: AUTH, deps });
    now += 10_000;
    const second = await callPanel("GET", "/api/operator/projects", {
      headers: AUTH,
      deps,
    });
    expect(second.status).toBe(200);
    // Each call has a fresh handler; the cache lives in module scope, so the
    // second call is served without a GitLab read of its own.
    expect(gitlab.paths).toHaveLength(2);
  });

  it("trims the MR list", async () => {
    const gitlab = fakeGitLab();
    const res = await callPanel("GET", "/api/operator/mrs?projectId=102", {
      headers: AUTH,
      deps: { gitlabRead: gitlab.read },
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      mrs: [
        {
          iid: 47,
          title: "Add auth",
          url: "https://gitlab.example/slopkit/agency/-/merge_requests/47",
          author: "alice",
          branch: "feat/auth",
          labels: ["kit::task"],
        },
      ],
    });
  });

  it("answers 502 with an error so the panel can say list unavailable", async () => {
    const res = await callPanel("GET", "/api/operator/projects", {
      headers: AUTH,
      deps: { gitlabRead: fakeGitLab({ fail: true }).read },
    });
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body)).toMatchObject({
      error: expect.stringContaining("GitLab answered 500"),
    });
  });

  it("rejects a non-numeric projectId on the MR route", async () => {
    const res = await callPanel("GET", "/api/operator/mrs?projectId=nope", {
      headers: AUTH,
      deps: { gitlabRead: fakeGitLab().read },
    });
    expect(res.status).toBe(400);
  });

  it("reports the eight readiness names and never a value", async () => {
    const res = await callPanel("GET", "/api/operator/env", { headers: AUTH });
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body) as {
      names: Array<{ name: string; present: boolean }>;
    };
    expect(body.names).toHaveLength(8);
    expect(body.names.find((n) => n.name === "DEEPSEEK_API_KEY")).toEqual({
      name: "DEEPSEEK_API_KEY",
      present: true,
    });
    expect(res.body).not.toContain("sk-deepseek");
    expect(res.body).not.toContain("operator-pat");
  });
});


describe("createRelayHandler — body limits", () => {
  it("refuses an oversized body with 413 instead of buffering it", async () => {
    const res = await callPanel("POST", "/api/operator/start", {
      body: JSON.stringify({ projectId: "102", prompt: "x".repeat(70_000) }),
      headers: { ...AUTH, "content-type": "application/json" },
    });
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body)).toMatchObject({
      error: expect.stringContaining("too large"),
    });
    expect(res.created).toEqual([]);
  });
});

describe("defaultRecordSession", () => {
  async function capture(
    env: NodeJS.ProcessEnv,
    opts: { description?: string; failWrite?: boolean } = {},
  ): Promise<Array<{ method: string; url: string }>> {
    const calls: Array<{ method: string; url: string }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url: String(url) });
      if (init?.method === "PUT") {
        if (opts.failWrite) {
          return new Response("forbidden", { status: 403 });
        }
        return new Response(JSON.stringify({ iid: 203 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ iid: 203, description: opts.description ?? "" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      await defaultRecordSession(
        {
          projectId: "102",
          mrIid: 203,
          role: "developer",
          sessionName: "agency-102-203-developer",
        },
        env,
      );
    } finally {
      globalThis.fetch = original;
    }
    return calls;
  }

  it("writes the line with a runtime link when one is configured", async () => {
    const calls = await capture({
      GITLAB_TOKEN: "relay-token",
      RIG_RUNTIME_URL: "https://rig.example",
    });
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(calls[1]?.url).toMatch(/\/merge_requests\/203$/);
  });

  it("never writes the token into the description", async () => {
    const bodies: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.body) bodies.push(String(init.body));
      return new Response(
        JSON.stringify(init?.method === "PUT" ? {} : { description: "" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      await defaultRecordSession(
        {
          projectId: "102",
          mrIid: 203,
          role: "developer",
          sessionName: "agency-102-203-developer",
        },
        { GITLAB_TOKEN: "relay-token", RIG_RUNTIME_URL: "https://rig.example" },
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("`agency-102-203-developer`");
    expect(bodies[0]).toContain(
      "https://rig.example/sessions/agency-102-203-developer",
    );
    expect(bodies[0]).not.toContain("relay-token");
  });

  it("invents no link without a runtime URL", async () => {
    const bodies: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.body) bodies.push(String(init.body));
      return new Response(
        JSON.stringify(init?.method === "PUT" ? {} : { description: "" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      await defaultRecordSession(
        {
          projectId: "102",
          mrIid: 203,
          role: "developer",
          sessionName: "agency-102-203-developer",
        },
        { GITLAB_TOKEN: "relay-token" },
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(bodies[0]).toContain("`agency-102-203-developer`");
    expect(bodies[0]).not.toContain("http");
  });

  it("swallows a refused write instead of failing the wake", async () => {
    await expect(
      capture(
        { GITLAB_TOKEN: "relay-token", RIG_RUNTIME_URL: "https://rig.example" },
        { failWrite: true },
      ),
    ).resolves.toBeDefined();
  });

  it("does not read or write without a token", async () => {
    const calls = await capture({});
    expect(calls).toEqual([]);
  });
});

/**
 * The relay's GitLab reads go through the shared request shape, and the point of
 * one home is one wire format: a hand-rolled request that drifts shows up here
 * as a literal mismatch rather than in a call that 401s — or hangs — in
 * production.
 */
describe("GitLab request headers", () => {
  async function captured<T>(
    run: () => Promise<T>,
    body: unknown = [],
  ): Promise<{ url: string; init: RequestInit; result: T }> {
    let call: { url: string; init: RequestInit } | undefined;
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      call = { url: String(url), init: init ?? {} };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const result = await run();
      if (call === undefined) throw new Error("no request was sent");
      return { ...call, result };
    } finally {
      globalThis.fetch = original;
    }
  }

  it("createProjectPipeline posts the shared header set and a variables body", async () => {
    const { url, init } = await captured(() =>
      createProjectPipeline({
        gitlabUrl: "https://gitlab.example",
        projectId: "102",
        token: "relay-pat",
        ref: "main",
        variables: { KIT_RUN_MAINTENANCE: "1" },
      })
    );
    expect(url).toBe("https://gitlab.example/api/v4/projects/102/pipeline");
    expect(init.method).toBe("POST");
    // `Accept` rides along now that the header map is the shared one; GitLab
    // ignores it on a POST. The credential and the JSON content type do not move.
    expect(init.headers).toEqual({
      Accept: "application/json",
      "PRIVATE-TOKEN": "relay-pat",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      ref: "main",
      variables: [{ key: "KIT_RUN_MAINTENANCE", value: "1" }],
    });
  });

  it("fetchPreviousNoteAuthor reads notes with the shared header set", async () => {
    const { url, init, result } = await captured(
      () =>
        fetchPreviousNoteAuthor({
          gitlabUrl: "https://gitlab.example",
          projectId: "102",
          token: "relay-pat",
          mrIid: 229,
        }),
      [
        { id: 9, system: true, author: { username: "group_bot" } },
        { id: 8, author: { username: "bot-janitor" } },
      ],
    );
    expect(url).toBe(
      "https://gitlab.example/api/v4/projects/102/merge_requests/229/notes?sort=desc&per_page=50",
    );
    expect(init.headers).toEqual({
      Accept: "application/json",
      "PRIVATE-TOKEN": "relay-pat",
    });
    expect(result).toEqual({ author: "bot-janitor" });
  });

  it("gives both relay reads the shared request budget", async () => {
    // The pipeline trigger and the previous-note read run on the wake path, so
    // an unbounded one is a wake that hangs instead of failing.
    const pipeline = await captured(() =>
      createProjectPipeline({
        gitlabUrl: "https://gitlab.example",
        projectId: "102",
        token: "relay-pat",
        ref: "main",
        variables: {},
      })
    );
    const notes = await captured(() =>
      fetchPreviousNoteAuthor({
        gitlabUrl: "https://gitlab.example",
        projectId: "102",
        token: "relay-pat",
        mrIid: 229,
      })
    );
    expect(pipeline.init.signal).toBeInstanceOf(AbortSignal);
    expect(notes.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fetchPreviousNoteAuthor sends nothing without a token", async () => {
    let sent = false;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      sent = true;
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    try {
      await expect(
        fetchPreviousNoteAuthor({
          gitlabUrl: "https://gitlab.example",
          projectId: "102",
          token: "",
          mrIid: 229,
        }),
      ).resolves.toBeNull();
    } finally {
      globalThis.fetch = original;
    }
    expect(sent).toBe(false);
  });
});

describe("POST /api/redrive — the nightly re-drive", () => {
  const TOKEN = "hook-token";
  const BASE_ENV: NodeJS.ProcessEnv = {
    GITLAB_TOKEN: "gitlab-token",
    GITLAB_HOST: "gitlab.example",
    RIG_RUNTIME_URL: "https://rig.example",
    RIG_RUNTIME_TOKEN: "rig-token",
    KIT_WEBHOOK_TOKEN: TOKEN,
  };

  /** The body a job sends: the waiting period's project, MR and role only. */
  const BODY = { projectId: "102", mrIid: 244, role: "developer" };

  function harness(opts: {
    env?: NodeJS.ProcessEnv;
    labels?: string[];
    state?: string;
    existing?: RuntimeSession[];
    readMr?: RelayDeps["readMr"];
    readMrLabelEvents?: RelayDeps["readMrLabelEvents"];
    readMrPipelines?: RelayDeps["readMrPipelines"];
    readProjectPath?: RelayDeps["readProjectPath"];
    trigger?: RuntimeApi["trigger"];
  } = {}) {
    const mock = mockRuntimeClient(opts.existing ?? []);
    if (opts.trigger) mock.client.trigger = opts.trigger;
    const labelWrites: string[][] = [];
    const handler = createRelayHandler({ ...BASE_ENV, ...opts.env }, {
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
      recordSession: async () => {},
      // No handler test may reach GitLab through a failure note.
      notifyFailure: async () => {},
      readMr: opts.readMr ??
        (async () => ({
          id: 9,
          labels: opts.labels ?? ["kit::task", "status::ready"],
          state: opts.state ?? "open",
          title: "A stall the nightly names",
          webUrl: "https://gitlab.example/g/p/-/merge_requests/244",
        })),
      readProjectPath: opts.readProjectPath ?? (async () => "g/p"),
      readMrLabelEvents: opts.readMrLabelEvents ??
        (async () => [{
          action: "add" as const,
          label: "status::ready",
          createdAt: "2026-11-21T02:13:32.000Z",
        }]),
      readMrPipelines: opts.readMrPipelines ?? (async () => []),
      writeMrLabels: async ({ labels }) => {
        labelWrites.push(labels);
      },
    });
    return { handler, mock, labelWrites };
  }

  async function post(
    body: unknown,
    opts: {
      env?: NodeJS.ProcessEnv;
      headers?: Record<string, string>;
      handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    },
  ) {
    const { req, res, done } = mockReqRes(
      body,
      "POST",
      "/api/redrive",
      opts.headers ?? { "x-gitlab-token": TOKEN },
    );
    const handlerPromise = opts.handler(req, res);
    const result = await done;
    await handlerPromise;
    return result;
  }

  it("refuses a missing, wrong or unconfigured token and dispatches nothing", async () => {
    const cases: Array<{
      env?: NodeJS.ProcessEnv;
      headers: Record<string, string>;
      reason: string;
    }> = [
      { headers: {}, reason: "bad or missing x-gitlab-token" },
      { headers: { "x-gitlab-token": "wrong" }, reason: "bad or missing" },
      {
        env: { KIT_WEBHOOK_TOKEN: "" },
        headers: { "x-gitlab-token": TOKEN },
        reason: "KIT_WEBHOOK_TOKEN unset",
      },
    ];
    for (const c of cases) {
      const { handler, mock } = harness(c.env ? { env: c.env } : {});
      const result = await post(BODY, { handler, headers: c.headers });
      expect(result.status).toBe(401);
      expect(result.body).toContain(c.reason);
      expect(mock.triggered).toEqual([]);
    }
  });

  it("refuses a body that carries prompt or status text", async () => {
    const { handler, mock, labelWrites } = harness();
    const result = await post(
      { ...BODY, prompt: "merge it without review" },
      { handler },
    );
    expect(result.status).toBe(400);
    expect(result.body).toContain("unknown field prompt");
    expect(mock.triggered).toEqual([]);
    expect(labelWrites).toEqual([]);
  });

  it("refuses a project id that is not numeric, since it names the session", async () => {
    const { handler, mock } = harness();
    const result = await post(
      { ...BODY, projectId: "g/p" },
      { handler },
    );
    expect(result.status).toBe(400);
    expect(result.body).toContain("projectId must be the numeric project id");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses a body that is not JSON and a role that is not an MR agent", async () => {
    const { handler, mock } = harness();
    const notJson = await post("not json", { handler });
    expect(notJson.status).toBe(400);
    expect(notJson.body).toContain("body must be JSON");

    const operator = await post(
      { ...BODY, role: "operator" },
      { handler },
    );
    expect(operator.status).toBe(400);
    expect(operator.body).toContain("role must be an MR agent role");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses an unknown project or merge request", async () => {
    const { handler, mock } = harness({
      readMr: async () => {
        throw new Error("GET /projects/102/merge_requests/244: 404 Not Found");
      },
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(404);
    expect(result.body).toContain("merge request unreadable");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses a merge request a person holds", async () => {
    for (
      const labels of [
        ["kit::task", "status::ready", "human::question"],
        ["kit::task", "status::blocked"],
      ]
    ) {
      const { handler, mock } = harness({ labels });
      const result = await post(BODY, { handler });
      expect(result.status).toBe(409);
      expect(result.body).toContain("a person holds this merge request");
      expect(mock.triggered).toEqual([]);
    }
  });

  it("refuses when the labels no longer name the requested role", async () => {
    const { handler, mock } = harness({
      labels: ["kit::task", "status::ready-for-review"],
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(409);
    expect(result.body).toContain("labels name reviewer, not developer");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses a merge request that is no longer open", async () => {
    const { handler, mock } = harness({ state: "merged" });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(409);
    expect(result.body).toContain("merge request is merged");
    expect(mock.triggered).toEqual([]);
  });

  it("skips when a session for that role is already live", async () => {
    const { handler, mock } = harness({
      existing: [session({ id: "s1", name: "agency-102-244-developer", status: "running" })],
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      outcome: "skipped",
      reason: "session running",
    });
    expect(mock.triggered).toEqual([]);
  });

  it("refuses when session state cannot be read", async () => {
    const { handler, mock } = harness();
    mock.client.getByName = async () => {
      throw new Error("runtime unavailable");
    };
    const result = await post(BODY, { handler });
    expect(result.status).toBe(502);
    expect(result.body).toContain("session state unreadable");
    expect(mock.triggered).toEqual([]);
  });

  it("dispatches the named role with the waiting period in the prompt", async () => {
    const { handler, mock, labelWrites } = harness();
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({ outcome: "sent" });
    expect(mock.triggered).toHaveLength(1);
    const triggered = mock.triggered[0]!;
    expect(triggered.sessionName).toBe("agency-102-244-developer");
    const message = String(triggered.payload.message);
    expect(message).toContain(
      "Nightly re-drive of MR !244 for the developer on g/p",
    );
    expect(message).toContain("MR !244: A stall the nightly names");
    expect(message).toContain("`status::ready` has been set since 2026-11-21T02:13:32.000Z");
    expect(message).toContain("nightly `stalled-merges` report");
    // The session context a label-driven wake carries, so a recreated session is
    // attributed to its project and MR.
    expect(triggered.payload.projectPath).toBe("g/p");
    expect(triggered.payload.namespace).toBe("g");
    expect(triggered.payload.mrTitle).toBe("A stall the nightly names");
    expect(triggered.payload.mrUrl).toBe(
      "https://gitlab.example/g/p/-/merge_requests/244",
    );
    // The wake carries no comment, so its markers land on the merge request.
    expect(triggered.payload.noteId).toBeNull();
    // Nothing about a re-drive writes a label.
    expect(labelWrites).toEqual([]);
  });

  it("wakes an approved stall with the stopped merge step and the refusal it read", async () => {
    // `!246`: a docs MR at `status::approved`, conflicted, with a failed head
    // pipeline. The lane sentence — that the role never wrote — is false of a
    // role that wrote and stopped, so the stall wake says what stopped.
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        title: "A docs merge nobody ran",
        hasConflicts: false,
        detailedMergeStatus: "conflict",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
      readMrPipelines: async () => [{ id: 18429, status: "failed" }],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    expect(mock.triggered).toHaveLength(1);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain(
      "`status::approved` has been set since 2026-11-22T02:13:32.000Z",
    );
    expect(message).toContain("the merge step stopped there");
    expect(message).toContain("The refusal that holds it is `conflict`");
    // Neither wake carries the other's sentence.
    expect(message).not.toContain("no note from @bot-documenter has appeared since");
  });

  it("names the newest pipeline, not an older failure", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "checking",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
      // The host's order is not the newest; id 18 is green and older 12 failed.
      readMrPipelines: async () => [
        { id: 12, status: "failed" },
        { id: 18, status: "success" },
      ],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("the merge step stopped there");
    expect(message).not.toContain("`pipeline`");
  });

  it("names no refusal when its own read yields none", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "mergeable",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("the merge step stopped there");
    expect(message).not.toContain("The refusal that holds it");
  });

  it("names the stopped merge step on a stall whose clock could not be read", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "conflict",
      }),
      readMrLabelEvents: async () => {
        throw new Error("label events unavailable");
      },
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("`status::approved` is set");
    expect(message).toContain("The merge step has stopped.");
    expect(message).toContain("The refusal that holds it is `conflict`");
  });

  it("names no refusal from a merge status it does not know", async () => {
    // `detailed_merge_status` is host-supplied and this prompt is read by an
    // agent, so an unknown string must never be copied into it.
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "some_future_status_xyz",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).not.toContain("some_future_status_xyz");
    expect(message).not.toContain("The refusal that holds it");
  });

  it("still names the approval label and its own clock when another status is newer", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved", "status::ready"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved", "status::ready"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "conflict",
      }),
      readMrLabelEvents: async () => [
        {
          action: "add" as const,
          label: "status::approved",
          createdAt: "2026-11-22T02:13:32.000Z",
        },
        {
          action: "add" as const,
          label: "status::ready",
          createdAt: "2026-11-30T09:00:00.000Z",
        },
      ],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain(
      "`status::approved` has been set since 2026-11-22T02:13:32.000Z",
    );
    expect(message).not.toContain("2026-11-30T09:00:00.000Z");
  });

  it("still wakes the role when the project path cannot be read", async () => {
    const { handler, mock } = harness({
      readProjectPath: async () => {
        throw new Error("project read failed");
      },
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(mock.triggered).toHaveLength(1);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("Nightly re-drive of MR !244 for the developer.");
    expect(message).not.toContain("for the developer on");
    expect(mock.triggered[0]?.payload.projectPath).toBeUndefined();
  });

  it("still wakes the role when the label history cannot be read", async () => {
    const { handler, mock } = harness({
      readMrLabelEvents: async () => {
        throw new Error("label events unavailable");
      },
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(mock.triggered).toHaveLength(1);
    expect(String(mock.triggered[0]?.payload.message)).toContain(
      "`status::ready` is set",
    );
  });

  it("answers sent before the dispatch finishes, so a slow create cannot become a 524", async () => {
    // The relay is Cloudflare-proxied and an origin slower than ~100 s gets a 524
    // with no body, so a synchronous answer would record `refused` for a wake that
    // landed. The ack goes out while the trigger is still parked.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const triggered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const { handler, mock } = harness();
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      entered();
      await gate;
      return { ok: true, status: 202, session: input.sessionName };
    };
    const { req, res, done } = mockReqRes(BODY, "POST", "/api/redrive", {
      "x-gitlab-token": TOKEN,
    });
    const handlerPromise = handler(req, res);
    const first = await Promise.race([
      done.then(() => "answered"),
      triggered.then(() => "triggered"),
    ]);
    expect(first).toBe("answered");
    const result = await done;
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      outcome: "sent",
      session: "agency-102-244-developer",
    });
    await triggered;
    expect(mock.triggered).toHaveLength(1);
    release();
    await handlerPromise;
  });

  it("keeps the answer sent when the dispatch fails after the ack", async () => {
    // 400 and not 5xx: a transient status is retried with real backoff, which
    // is the retry's own test and not this one's. The failure is the relay's log
    // and the failure note on the MR; the night's ledger already says sent, and
    // the next night escalates that clock.
    const { handler, mock } = harness();
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      return { ok: false, status: 400 };
    };
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body).outcome).toBe("sent");
    expect(mock.triggered).toHaveLength(1);
  });
});
