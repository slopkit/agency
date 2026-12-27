import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import type {
  CreateSessionInputWithEnv,
  RuntimeApi,
} from "../dispatch.ts";
import { createRelayHandler, type RelayDeps } from "../server.ts";
import {
  mockReqRes,
  mockRuntimeClient,
  resetRelayState,
  session,
} from "../test-support.ts";

afterEach(resetRelayState);

// ---------------------------------------------------------------------------
// The operator start panel's routes (auth, start, lists, readiness).
// ---------------------------------------------------------------------------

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

  it("answers 401 on an unknown operator path before matching it, and 404 JSON after auth", async () => {
    const denied = await callPanel("GET", "/api/operator/nope", { headers: {} });
    expect(denied.status).toBe(401);
    expect(denied.headers).toEqual({ "Content-Type": "application/json" });

    const missing = await callPanel("GET", "/api/operator/nope", {
      headers: AUTH,
    });
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({ error: "not found" });
    expect(missing.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("uses a connection-shaped env's own runtime token", async () => {
    const connection = {
      id: "acme-gh",
      tenantId: "acme",
      forge: "github" as const,
      apiUrl: "https://api.github.com",
      webUrl: "https://github.com",
      identityMode: "single" as const,
      shared: { username: "acme-bot", tokenRef: "env://ACME_TOKEN" },
      webhookSecretRef: "env://ACME_HOOK",
    };
    const handler = createRelayHandler(
      {
        KIT_FORGE: "github",
        GITHUB_API_URL: "https://api.github.com",
        KIT_FORGE_WEB_URL: "https://github.com",
        GITLAB_TOKEN: "acme-token",
        RIG_RUNTIME_TOKEN: "acme-rig",
        KIT_WEBHOOK_TOKEN: "acme-hook",
      },
      { connection, transcripts: null },
    );
    const denied = mockReqRes("", "GET", "/api/operator/env");
    const deniedPromise = handler(denied.req, denied.res);
    const deniedResult = await denied.done;
    await deniedPromise;
    expect(deniedResult.status).toBe(401);

    const ok = mockReqRes("", "GET", "/api/operator/env", {
      authorization: "Bearer acme-rig",
    });
    const okPromise = handler(ok.req, ok.res);
    const okResult = await ok.done;
    await okPromise;
    expect(okResult.status).toBe(200);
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

  it("keeps the bare content type on JSON replies and the HTML form reply", async () => {
    const ready = await callPanel("GET", "/api/operator/env", {
      headers: AUTH,
    });
    expect(ready.headers).toEqual({ "Content-Type": "application/json" });

    const form = await callPanel("POST", "/api/operator/start", {
      body: { projectId: "102", conversationId: "c1-102" },
      headers: { ...AUTH, accept: "text/html" },
    });
    expect(form.status).toBe(200);
    expect(form.headers).toEqual({
      "Content-Type": "text/html; charset=utf-8",
    });
  });
});

describe("createRelayHandler — operator body limits", () => {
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
