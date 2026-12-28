import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import {
  consumeColdStartHint,
  markColdStartHint,
} from "../src/relay/cold-start.ts";
import {
  decidePreflight,
  type PreflightDecision,
} from "../src/agent-ci/preflight.ts";
import { createOperatorIdentity } from "../src/relay/operator-identity.ts";
import type { AgentWork } from "../src/relay/types.ts";
import {
  createRelayHandler,
  resetJanitorSweeps,
  type RelayDeps,
} from "./server.ts";
import { createHmac } from "node:crypto";
import type { ForgeConnection } from "../src/tenants/types.ts";
import {
  createWebhookHandler,
  webhookHookUrl,
  type WebhookWiring,
} from "./webhook.ts";
import { makeTrigger } from "./env-deps.ts";
import type {
  CreateSessionInputWithEnv,
  RuntimeApi,
  TriggerInput,
} from "./dispatch.ts";
import type { RelayEventLog } from "./event-log.ts";
import {
  createRelayObservability,
  getRelayObservability,
  setRelayObservability,
  type RelayEvent,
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

type HookResult = {
  status: number;
  body: string;
  created: CreateSessionInputWithEnv[];
  prompted: Array<{ id: string; prompt: string }>;
  triggered: TriggerInput[];
  deleted: string[];
  resumed: string[];
  getByName: string[];
  listCalls: number;
  order: string[];
};

const HOOK_ENV: NodeJS.ProcessEnv = {
  GITLAB_TOKEN: "test-token",
  GITLAB_HOST: "gitlab.example",
  RIG_RUNTIME_URL: "https://rig.example",
  RIG_RUNTIME_TOKEN: "rig-token",
  KIT_WEBHOOK_TOKEN: "test-token",
};

async function postHook(
  event: unknown,
  deps: RelayDeps = {},
  env: NodeJS.ProcessEnv = HOOK_ENV,
  existing: RuntimeSession[] = [],
): Promise<HookResult> {
  const token = env.KIT_WEBHOOK_TOKEN ?? "test-token";
  const hookEnv = { ...env, KIT_WEBHOOK_TOKEN: token };
  const mock = mockRuntimeClient(existing);
  const handler = createRelayHandler(hookEnv, {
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
    // The session index is a description write against GitLab. These cases are
    // about the wake, not the write, and no handler test may reach the network;
    // the writer itself is covered by `defaultRecordSession` below.
    recordSession: async () => {},
    ...deps,
  });
  const { req, res, done } = mockReqRes(event, "POST", "/hooks/gitlab", {
    "x-gitlab-token": token,
  });
  const handlerPromise = handler(req, res);
  const result = await done;
  await handlerPromise;
  return { ...result, ...mock };
}

// `persisted: null` (not the bare ring, whose `persisted` is undefined) so the
// first handler to run builds its own ring instead of reusing one left behind
// by an earlier file — otherwise a case can pass through another one's lane.
afterEach(() => {
  setRelayObservability(createRelayObservability({ persisted: null }));
  resetJanitorSweeps();
});


describe("webhookHookUrl", () => {
  it("prefers KIT_WEBHOOK_URL", () => {
    expect(webhookHookUrl(
      { KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab" },
      { host: "other.example" },
    )).toBe("https://relay.example/hooks/gitlab");
  });

  it("derives https from Host even when the ingress forwarded proto is http", () => {
    expect(webhookHookUrl({}, {
      host: "relay.slopkit.dev",
      "x-forwarded-proto": "http",
    })).toBe("https://relay.slopkit.dev/hooks/gitlab");
  });
});

describe("createRelayHandler — webhook auth", () => {
  const project = { id: 42, default_branch: "main" };
  const noteEvent = {
    object_kind: "note",
    user: { username: "alice" },
    project,
    object_attributes: { id: 10, note: "hi" },
    merge_request: {
      id: 1001,
      iid: 3,
      labels: ["kit::task", "status::ready"],
    },
  };

  function authHandler(env: NodeJS.ProcessEnv) {
    const mock = mockRuntimeClient();
    const handler = createRelayHandler(
      {
        GITLAB_TOKEN: "test-token",
        GITLAB_HOST: "gitlab.example",
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "rig-token",
        ...env,
      },
      {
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
        // No test may reach the network through the description write.
        recordSession: async () => {},
      },
    );
    return { handler, mock };
  }

  it("rejects a webhook without a valid X-Gitlab-Token", async () => {
    const { handler, mock } = authHandler({ KIT_WEBHOOK_TOKEN: "secret" });
    const { req, res, done } = mockReqRes(noteEvent);
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(401);
    expect(mock.created).toEqual([]);
  });

  it("rejects a webhook with a mismatched X-Gitlab-Token", async () => {
    const { handler, mock } = authHandler({ KIT_WEBHOOK_TOKEN: "secret" });
    const { req, res, done } = mockReqRes(
      noteEvent,
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "wrong" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(401);
    expect(mock.created).toEqual([]);
  });

  it("dispatches a webhook with the matching X-Gitlab-Token", async () => {
    const { handler, mock } = authHandler({ KIT_WEBHOOK_TOKEN: "secret" });
    const { req, res, done } = mockReqRes(
      noteEvent,
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "secret" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(204);
    expect(mock.triggered).toHaveLength(1);
  });

  it("fails closed and rejects when KIT_WEBHOOK_TOKEN is unset", async () => {
    const { handler, mock } = authHandler({});
    const { req, res, done } = mockReqRes(noteEvent);
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(401);
    expect(mock.created).toEqual([]);
  });

  it("rejects when KIT_WEBHOOK_TOKEN is empty even with a header", async () => {
    const { handler, mock } = authHandler({ KIT_WEBHOOK_TOKEN: "" });
    const { req, res, done } = mockReqRes(
      noteEvent,
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "anything" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(401);
    expect(mock.created).toEqual([]);
  });
});

describe("createRelayHandler — async ack", () => {
  const project = { id: 42, default_branch: "main" };

  it("acks 204 before the slow Rig trigger completes", async () => {
    let triggerFinished = false;
    const mock = mockRuntimeClient();
    mock.client.trigger = async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      triggerFinished = true;
      mock.triggered.push(input);
      return { ok: true, status: 202, session: "sess" };
    };
    const handler = createRelayHandler(
      {
        GITLAB_TOKEN: "test-token",
        GITLAB_HOST: "gitlab.example",
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "rig-token",
        KIT_WEBHOOK_TOKEN: "test-token",
      },
      {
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
        // No test may reach the network through the description write.
        recordSession: async () => {},
      },
    );
    const { req, res, done } = mockReqRes(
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
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "test-token" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    expect(result.status).toBe(204);
    expect(triggerFinished).toBe(false);
    await handlerPromise;
    expect(triggerFinished).toBe(true);
    expect(mock.triggered).toHaveLength(1);
  });
});


describe("createRelayHandler — Rig dispatch", () => {
  const project = { id: 42, default_branch: "main" };

  it("creates sessions for human MR notes; no pipeline create", async () => {
    const createProjectPipeline = vi.fn(async () =>
      new Response("{}", { status: 201 })
    );
    const fetchPreviousNoteAuthor = vi.fn(async () => "bot-planner");
    const { status, triggered } = await postHook(
      {
        object_kind: "note",
        user: { username: "alice" },
        project,
        object_attributes: { id: 10, note: "please deepen @bot-developer" },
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
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-3-developer",
      "agency-42-3-planner",
    ]);
    expect(
      triggered.every((t) => t.payload.message === "please deepen @bot-developer"),
    ).toBe(true);
  });

  it("hands each dispatched session to the MR's session index", async () => {
    const recorded: Array<{ role: string; sessionName: string }> = [];
    await postHook(
      {
        object_kind: "note",
        user: { username: "alice" },
        project,
        object_attributes: { id: 10, note: "please deepen @bot-developer" },
        merge_request: {
          id: 1001,
          iid: 3,
          labels: ["kit::task", "status::ready"],
        },
      },
      {
        fetchPreviousNoteAuthor: async () => "bot-planner",
        recordSession: async (opts) => {
          recorded.push({ role: opts.role, sessionName: opts.sessionName });
        },
      },
    );
    expect(recorded).toEqual([
      { role: "developer", sessionName: "agency-42-3-developer" },
      { role: "planner", sessionName: "agency-42-3-planner" },
    ]);
  });

  it("routes @bot-steward mentions to the agency day session with MR context", async () => {
    const saved = process.env.KIT_STEWARD_DATE;
    process.env.KIT_STEWARD_DATE = "2026-10-03";
    try {
      const { status, created } = await postHook({
        object_kind: "note",
        user: { username: "alice" },
        project: {
          id: 42,
          default_branch: "main",
          path_with_namespace: "slopkit/child",
        },
        object_attributes: { id: 10, note: "@bot-steward please sweep" },
        merge_request: {
          id: 1001,
          iid: 3,
          title: "Add auth",
          web_url: "https://gitlab.example/g/p/-/merge_requests/3",
          labels: [{ title: "kit::spec" }],
        },
      }, {}, { ...HOOK_ENV, KIT_STEWARD_DATE: "2026-10-03" });
      expect(status).toBe(204);
      expect(created).toHaveLength(1);
      expect(created[0]?.name).toBe("agency-steward-2026-10-03");
      expect(created[0]?.agent).toBe(
        "repo.slopkit.dev/agency-steward:latest",
      );
      expect(created[0]?.work?.context).toMatchObject({
        role: "steward",
        mode: "mention",
        date: "2026-10-03",
        mentionProjectId: "42",
        mentionProjectPath: "slopkit/child",
        mrIid: 3,
        mrId: 1001,
        noteId: 10,
        noteBody: "@bot-steward please sweep",
        author: "alice",
        mrTitle: "Add auth",
        mrUrl: "https://gitlab.example/g/p/-/merge_requests/3",
      });
    } finally {
      if (saved === undefined) delete process.env.KIT_STEWARD_DATE;
      else process.env.KIT_STEWARD_DATE = saved;
    }
  });

  it("routes @bot-operator mentions to the conversation session, never an MR-scoped one", async () => {
    const saved = {
      token: process.env.KIT_TOKEN_OPERATOR,
      repoUrl: process.env.KIT_OPERATOR_REPO_URL,
    };
    process.env.KIT_TOKEN_OPERATOR = "operator-pat";
    // The clone URL assertion below is about the default; a runner that
    // overrides the knob must not decide the expected value.
    delete process.env.KIT_OPERATOR_REPO_URL;
    try {
      const resolveClone = vi.fn(async () => {
        throw new Error("resolveClone must not run for the operator");
      });
      const { status, created, getByName } = await postHook(
        {
          object_kind: "note",
          user: { username: "alice" },
          project: {
            id: 42,
            default_branch: "main",
            path_with_namespace: "slopkit/child",
          },
          object_attributes: { id: 10, note: "@bot-operator have a look" },
          merge_request: {
            id: 1001,
            iid: 3,
            title: "Add auth",
            web_url: "https://gitlab.example/g/p/-/merge_requests/3",
            labels: [{ title: "kit::spec" }, { title: "status::blocked" }],
          },
        },
        {
          // Labels map to no state role, so the operator is the only dispatch.
          // The spy proves the operator path never calls resolveClone.
          resolveClone: async (work) =>
            work.role === "operator"
              ? await resolveClone()
              : { cloneUrl: "https://gitlab.example/g/p.git", branch: "main" },
        },
        { ...HOOK_ENV, KIT_TOKEN_OPERATOR: "operator-pat" },
      );
      expect(status).toBe(204);
      expect(created).toHaveLength(1);
      expect(created[0]?.name).toBe("agency-operator-3-42");
      expect(created[0]?.agent).toBe(
        "repo.slopkit.dev/agency-operator:latest",
      );
      expect(created[0]?.workdir).toEqual({
        kind: "clone",
        url: "https://gitlab.techtailors.net/slopkit/chat-stack.git",
        ref: "main",
      });
      expect(created[0]?.env).toMatchObject({ GITLAB_TOKEN: "operator-pat" });
      expect(created[0]?.work?.context).toMatchObject({
        conversationId: "bot-operator-3-42",
        role: "operator",
        mode: "mention",
        mentionProjectId: "42",
        mentionProjectPath: "slopkit/child",
        mrIid: 3,
        noteId: 10,
        author: "alice",
      });
      for (const name of getByName) {
        expect(name).not.toBe("agency-42-3-operator");
      }
    } finally {
      if (saved.token === undefined) delete process.env.KIT_TOKEN_OPERATOR;
      else process.env.KIT_TOKEN_OPERATOR = saved.token;
      if (saved.repoUrl === undefined) delete process.env.KIT_OPERATOR_REPO_URL;
      else process.env.KIT_OPERATOR_REPO_URL = saved.repoUrl;
    }
  });

  it("prompts a live operator conversation again on a second mention", async () => {
    const existing = session({
      id: "op-live",
      name: "agency-operator-3-42",
      agent: "repo.slopkit.dev/agency-operator:latest",
      status: "running",
    });
    const { created, prompted, triggered } = await postHook(
      {
        object_kind: "note",
        user: { username: "alice" },
        project: {
          id: 42,
          default_branch: "main",
          path_with_namespace: "slopkit/child",
        },
        object_attributes: { id: 12, note: "@bot-operator one more thing" },
        merge_request: {
          id: 1001,
          iid: 3,
          title: "Add auth",
          labels: [{ title: "kit::spec" }, { title: "status::blocked" }],
        },
      },
      {
        // Default deps would also wake the previous note author; isolate the
        // operator here so the prompt assertion is about the conversation.
        fetchPreviousNoteAuthor: async () => null,
      },
      undefined,
      [existing],
    );
    expect(created).toEqual([]);
    expect(triggered).toEqual([]);
    expect(prompted.map((p) => p.id)).toEqual(["op-live"]);
    expect(prompted[0]?.prompt).toContain("one more thing");
  });

  it("ignores bot-* agent notes", async () => {
    const { status, created, getByName } = await postHook({
      object_kind: "note",
      user: { username: "bot-developer" },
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
    const { status, triggered } = await postHook({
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
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-4-reviewer");
    expect(triggered[0]?.payload.message).toContain("kit/status labels updated");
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

  it("on kit::spec merge creates scaffolder split without wiping", async () => {
    const { triggered, listCalls, deleted } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "merge",
        id: 2001,
        iid: 8,
        labels: [{ title: "kit::spec" }, { title: "status::draft" }],
      },
    });
    expect(listCalls).toBe(0);
    expect(deleted).toEqual([]);
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-8-scaffolder");
    expect(triggered[0]?.payload.message).toContain("spec_split_to_plans");
    expect(triggered[0]?.payload.message).toContain("kit::spec");
  });

  it("on kit::spec merge prompts the warm scaffolder session", async () => {
    const env = {
      GITLAB_TOKEN: "test-token",
      GITLAB_HOST: "gitlab.example",
      RIG_RUNTIME_URL: "https://rig.example",
      RIG_RUNTIME_TOKEN: "rig-token",
    };
    const { triggered, prompted, deleted, listCalls } = await postHook(
      {
        object_kind: "merge_request",
        project,
        object_attributes: {
          action: "merge",
          id: 2001,
          iid: 8,
          labels: [{ title: "kit::spec" }, { title: "status::draft" }],
        },
      },
      {},
      env,
      [session({
        id: "warm-scaf",
        name: "agency-42-8-scaffolder",
        status: "running",
      })],
    );
    expect(listCalls).toBe(0);
    expect(deleted).toEqual([]);
    expect(prompted).toEqual([]);
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-8-scaffolder");
    expect(triggered[0]?.payload.message).toContain("spec_split_to_plans");
  });

  it("on kit::epic merge creates epic-split without wiping", async () => {
    const { triggered, listCalls, deleted } = await postHook({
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
    expect(listCalls).toBe(0);
    expect(deleted).toEqual([]);
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-9-scaffolder");
    expect(triggered[0]?.payload.message).toContain("kit::epic");
    expect(triggered[0]?.payload.message).toContain(".kit-split-epic-mr-9");
  });

  it("on merge without spec/epic only wipes: the docs step already happened", async () => {
    const { triggered, listCalls, getByName } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "merge",
        id: 2003,
        iid: 10,
        title: "Lower timeout",
        labels: [{ title: "kit::task" }, { title: "kit::documented" }],
      },
    });
    expect(listCalls).toBe(1);
    expect(getByName).toEqual([]);
    expect(triggered).toEqual([]);
  });

  it("on kit::docs merge wipes only", async () => {
    const { created, listCalls, getByName } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "merge",
        id: 2010,
        iid: 20,
        labels: [{ title: "kit::docs" }, { title: "status::approved" }],
      },
    });
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
    expect(listCalls).toBe(1);
  });

  describe("janitor post-merge sweep", () => {
    const refactorMerge = {
      object_kind: "merge_request",
      project: { ...project, path_with_namespace: "slopkit/child" },
      object_attributes: {
        action: "merge",
        id: 2020,
        iid: 30,
        title: "refactor: extract reader",
        labels: [{ title: "kit::refactor" }, { title: "status::deploy-approved" }],
      },
    };
    const env = {
      GITLAB_TOKEN: "test-token",
      GITLAB_HOST: "gitlab.example",
      RIG_RUNTIME_URL: "https://rig.example",
      RIG_RUNTIME_TOKEN: "rig-token",
      KIT_WEBHOOK_TOKEN: "test-token",
      KIT_TOKEN_JANITOR: "janitor-pat",
    };

    function survey(
      created: CreateSessionInputWithEnv[],
    ): CreateSessionInputWithEnv | undefined {
      return created.find((input) => input.agent.includes("agency-janitor"));
    }

    it("starts the next survey when the merged refactor emptied the lane", async () => {
      const readOpenJanitorMrs = vi.fn(async () => []);
      const { created, triggered } = await postHook(
        refactorMerge,
        { readOpenJanitorMrs },
        env,
      );
      // Nothing documents a refactor merge: the documentation step runs before
      // a merge, and a refactor has no documentation lane of its own.
      expect(triggered).toEqual([]);
      const request = survey(created);
      expect(request).toBeDefined();
      expect(request?.name).toBe(
        `agency-janitor-42-${new Date().toISOString().slice(0, 10)}`,
      );
      expect(request?.work?.context).toEqual(expect.objectContaining({
        mode: "survey",
        role: "janitor",
        projectId: "42",
        projectPath: "slopkit/child",
      }));
      // Full history, like the scheduled survey.
      expect(request?.workdir).toEqual(expect.objectContaining({ depth: 0 }));
      expect(request?.env?.GITLAB_TOKEN).toBe("janitor-pat");
      expect(readOpenJanitorMrs).toHaveBeenCalledWith({
        projectId: "42",
        token: "test-token",
      });
    });

    it("does not sweep while a refactor is already open", async () => {
      const readOpenJanitorMrs = vi.fn(async () => [
        { iid: 31, labels: ["kit::refactor"] },
      ]);
      const { created } = await postHook(
        refactorMerge,
        { readOpenJanitorMrs },
        env,
      );
      expect(survey(created)).toBeUndefined();
    });

    it("does not sweep while a janitor plan is already open", async () => {
      const readOpenJanitorMrs = vi.fn(async () => [
        {
          iid: 32,
          labels: ["kit::spec"],
          author: { username: "bot-janitor" },
        },
      ]);
      const { created } = await postHook(
        refactorMerge,
        { readOpenJanitorMrs },
        env,
      );
      expect(survey(created)).toBeUndefined();
    });

    it("ignores another role's open spec", async () => {
      const readOpenJanitorMrs = vi.fn(async () => [
        {
          iid: 33,
          labels: ["kit::spec"],
          author: { username: "bot-steward" },
        },
      ]);
      const { created } = await postHook(
        refactorMerge,
        { readOpenJanitorMrs },
        env,
      );
      expect(survey(created)).toBeDefined();
    });

    it("does not sweep for a non-refactor merge", async () => {
      const readOpenJanitorMrs = vi.fn(async () => []);
      const { created } = await postHook({
        object_kind: "merge_request",
        project,
        object_attributes: {
          action: "merge",
          id: 2021,
          iid: 31,
          labels: [{ title: "kit::task" }],
        },
      }, { readOpenJanitorMrs }, env);
      expect(survey(created)).toBeUndefined();
      expect(readOpenJanitorMrs).not.toHaveBeenCalled();
    });

    it("sweeps once for one merged MR, however often the hook is retried", async () => {
      const readOpenJanitorMrs = vi.fn(async () => []);
      const first = await postHook(
        refactorMerge,
        { readOpenJanitorMrs },
        env,
      );
      expect(survey(first.created)).toBeDefined();
      const retry = await postHook(
        refactorMerge,
        { readOpenJanitorMrs },
        env,
      );
      expect(survey(retry.created)).toBeUndefined();
    });

    it("skips when the janitor has no PAT", async () => {
      const readOpenJanitorMrs = vi.fn(async () => []);
      const { created } = await postHook(
        refactorMerge,
        { readOpenJanitorMrs },
        { ...env, KIT_TOKEN_JANITOR: "" },
      );
      expect(survey(created)).toBeUndefined();
    });
  });

  it("does not wake the tester for the testing it set itself", async () => {
    const labels = [{ title: "kit::task" }, { title: "status::testing" }];
    const { triggered } = await postHook({
      object_kind: "merge_request",
      project,
      user: { username: "bot-tester" },
      object_attributes: { action: "update", id: 2010, iid: 20, title: "feat", labels },
      changes: {
        labels: {
          previous: [{ title: "kit::task" }, { title: "status::approved" }],
          current: labels,
        },
      },
    });
    expect(triggered).toEqual([]);
  });

  it("wakes the tester when a person sets testing", async () => {
    const labels = [{ title: "kit::task" }, { title: "status::testing" }];
    const { triggered } = await postHook({
      object_kind: "merge_request",
      project,
      user: { username: "alice" },
      object_attributes: { action: "update", id: 2010, iid: 20, title: "feat", labels },
      changes: {
        labels: {
          previous: [{ title: "kit::task" }, { title: "status::approved" }],
          current: labels,
        },
      },
    });
    expect(triggered.map((t) => t.sessionName)).toEqual(["agency-42-20-tester"]);
  });

  it("dispatches the documenter at testing-done with the docs step prompt", async () => {
    const labels = [{ title: "kit::task" }, { title: "status::testing-done" }];
    const { status, triggered } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "update",
        id: 2011,
        iid: 21,
        title: "feat",
        labels,
      },
      changes: {
        labels: {
          previous: [{ title: "kit::task" }, { title: "status::testing" }],
          current: labels,
        },
      },
    });
    expect(status).toBe(204);
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-21-documenter",
    ]);
    const message = String(triggered[0]?.payload.message);
    expect(message).toContain("persona-documenter");
    expect(message).toContain("Documented-by: bot-documenter");
    expect(message).toContain("status::documented");
  });

  it("dispatches the reviewer at documented with the docs review prompt", async () => {
    const labels = [{ title: "kit::task" }, { title: "status::documented" }];
    const { triggered } = await postHook({
      object_kind: "merge_request",
      project,
      object_attributes: {
        action: "update",
        id: 2012,
        iid: 22,
        title: "feat",
        labels,
      },
      changes: {
        labels: {
          previous: [{ title: "kit::task" }, { title: "status::documenting" }],
          current: labels,
        },
      },
    });
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-22-reviewer",
    ]);
    const message = String(triggered[0]?.payload.message);
    expect(message).toContain("review-documentation");
    expect(message).toContain("status::deploy-approved");
  });

  it("posts a role-named failure note when an agent dispatch fails", async () => {
    const postMrNote = vi.fn(async () => undefined);
    const mock = mockRuntimeClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const handler = createRelayHandler(
      {
        GITLAB_TOKEN: "test-token",
        GITLAB_HOST: "gitlab.example",
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "rig-token",
        KIT_WEBHOOK_TOKEN: "test-token",
      },
      {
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
        postMrNote,
      },
    );
    const { req, res, done } = mockReqRes(
      {
        object_kind: "merge_request",
        project,
        object_attributes: {
          action: "update",
          id: 2012,
          iid: 22,
          labels: [
            { title: "kit::task" },
            { title: "status::draft" },
          ],
        },
        changes: {
          labels: {
            previous: [{ title: "kit::task" }],
            current: [
              { title: "kit::task" },
              { title: "status::draft" },
            ],
          },
        },
      },
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "test-token" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(204);
    expect(postMrNote).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 22,
      role: "planner",
      body: "Dispatch to planner failed: Rig 502",
    });
  });

  it("posts the failure note when an accepted wake stays silent", async () => {
    // SPEC Item 1 option (a) end to end: the trigger succeeds, and the note
    // comes from the durable stream read plus the session read, not from a
    // thrown dispatch — and only after one retry stayed silent too.
    const postMrNote = vi.fn(async () => undefined);
    const mock = mockRuntimeClient();
    const streamEntriesSince = vi.fn(async () => 0);
    const handler = createRelayHandler(
      {
        GITLAB_TOKEN: "test-token",
        GITLAB_HOST: "gitlab.example",
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "rig-token",
        KIT_WEBHOOK_TOKEN: "test-token",
      },
      {
        client: mock.client,
        transcripts: { streamEntriesSince },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        preflight: async (work) => ({
          skip: false,
          message: work.message,
          priorSuccessAt: null,
        }),
        resolveClone: async () => ({
          cloneUrl: "https://gitlab.example/g/p.git",
          branch: "main",
        }),
        // No test may reach the network through the description write.
        recordSession: async () => {},
        postMrNote,
      },
    );
    const { req, res, done } = mockReqRes(
      {
        object_kind: "merge_request",
        project,
        object_attributes: {
          action: "update",
          id: 2013,
          iid: 23,
          labels: [
            { title: "kit::task" },
            { title: "status::draft" },
          ],
        },
        changes: {
          labels: {
            previous: [{ title: "kit::task" }],
            current: [
              { title: "kit::task" },
              { title: "status::draft" },
            ],
          },
        },
      },
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "test-token" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(204);
    // The check is scheduled; let the microtask queue drain it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(streamEntriesSince).toHaveBeenCalled();
    expect(postMrNote).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 23,
      role: "planner",
      body:
        "Dispatch to planner failed: no visible reply within 0s " +
        "(conversation kit-mr-2013-planner); retried once " +
        "(triggered the session again) and stayed silent",
    });
  });

  describe("a silent wake after the merge wiped the session", () => {
    /** The merge happened after `event`; its wipe left no session behind. */
    async function silentHook(event: unknown) {
      const postMrNote = vi.fn(async () => undefined);
      const readMr = vi.fn(async () => ({ id: 2014, labels: [], state: "merged" }));
      const { triggered } = await postHook(event, {
        transcripts: { streamEntriesSince: async () => 0 },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        postMrNote,
        readMr,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { triggers: triggered.length, postMrNote, readMr };
    }

    it("starts nothing and posts nothing when the MR was open at the wake", async () => {
      const { triggers, postMrNote, readMr } = await silentHook({
        object_kind: "merge_request",
        project,
        object_attributes: {
          action: "update",
          state: "opened",
          id: 2014,
          iid: 24,
          labels: [{ title: "kit::task" }, { title: "status::ready" }],
        },
        changes: {
          labels: {
            previous: [{ title: "kit::task" }],
            current: [{ title: "kit::task" }, { title: "status::ready" }],
          },
        },
      });
      expect(readMr).toHaveBeenCalledWith({
        projectId: "42",
        mrIid: 24,
        token: "test-token",
      });
      expect(triggers).toBe(1);
      expect(postMrNote).not.toHaveBeenCalled();
    });

    it("sends a mention on an already merged MR again", async () => {
      const { triggers, postMrNote } = await silentHook({
        object_kind: "note",
        user: { username: "alice" },
        project,
        object_attributes: { id: 89, note: "@bot-documenter revert" },
        merge_request: { id: 2014, iid: 24, state: "merged", labels: [] },
      });
      expect(triggers).toBe(2);
      expect(postMrNote).toHaveBeenCalledTimes(1);
    });
  });

  it("on merged MR notes ignores leftover kit/status and wakes mentions", async () => {
    const { triggered } = await postHook({
      object_kind: "note",
      user: { username: "alice" },
      project,
      object_attributes: { id: 88, note: "@bot-documenter revert" },
      merge_request: {
        id: 2003,
        iid: 10,
        state: "merged",
        labels: ["kit::task", "status::deploy-approved"],
      },
    });
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-10-documenter",
    ]);
    expect(triggered[0]?.payload.message).toContain("@bot-documenter revert");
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
    // A human open with a kit:: kind and no status:: label only gets the draft
    // label written; it dispatches nothing. Stub that one GitLab write so the
    // case never reaches the network.
    const calls: string[] = [];
    vi.stubGlobal("fetch", (input: string | URL | Request) => {
      calls.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify({ iid: 13 }), { status: 200 }),
      );
    });
    try {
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
      expect(calls.some((url) => url.endsWith("/merge_requests/13"))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not dispatch when the scaffolder opens its own draft spec MR", async () => {
    const { status, triggered } = await postHook({
      object_kind: "merge_request",
      user: { username: "bot-scaffolder" },
      project,
      object_attributes: {
        action: "open",
        id: 1007,
        iid: 15,
        labels: [
          { title: "kit::spec" },
          { title: "status::draft" },
        ],
      },
    });
    expect(status).toBe(204);
    expect(triggered).toEqual([]);
  });

  it("dispatches the lane role when a bot-* agent opens a labelled MR", async () => {
    const { status, triggered } = await postHook({
      object_kind: "merge_request",
      user: { username: "bot-scaffolder" },
      project,
      object_attributes: {
        action: "open",
        id: 1009,
        iid: 17,
        labels: [
          { title: "kit::task" },
          { title: "status::draft" },
        ],
      },
    });
    expect(status).toBe(204);
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-17-planner");
    expect(triggered[0]?.payload.message).toContain("opened by bot-scaffolder");
  });

  it("wakes the state role when a human opens a labelled kit:: MR", async () => {
    // "Open a task and the planner picks it up" used to be false: a human-open
    // was silent, so the opener had to flip a label to kick the lane.
    const { triggered } = await postHook({
      object_kind: "merge_request",
      user: { username: "alice" },
      project,
      object_attributes: {
        action: "open",
        id: 1010,
        iid: 18,
        labels: [
          { title: "kit::task" },
          { title: "status::draft" },
        ],
      },
    });
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-18-planner");
    expect(String(triggered[0]?.payload.message)).toContain("opened by alice");
  });

  it("stays silent when a human opens an MR with no kit:: kind", async () => {
    const { triggered } = await postHook({
      object_kind: "merge_request",
      user: { username: "alice" },
      project,
      object_attributes: {
        action: "open",
        id: 1011,
        iid: 19,
        labels: [{ title: "status::draft" }],
      },
    });
    expect(triggered).toEqual([]);
  });

  it("does not dispatch a guardian spec MR open (kit::spec + kit::protector)", async () => {
    const { triggered } = await postHook({
      object_kind: "merge_request",
      user: { username: "bot-guardian" },
      project,
      object_attributes: {
        action: "open",
        id: 1008,
        iid: 16,
        labels: [
          { title: "kit::spec" },
          { title: "kit::protector" },
          { title: "status::draft" },
        ],
      },
    });
    expect(triggered).toEqual([]);
  });

  it("dispatches the lane role when a kit::protector MR opens (guardian self-approving)", async () => {
    const { status, triggered } = await postHook({
      object_kind: "merge_request",
      user: { username: "bot-guardian" },
      project,
      object_attributes: {
        action: "open",
        id: 1003,
        iid: 14,
        labels: [
          { title: "kit::task" },
          { title: "kit::protector" },
          { title: "status::draft" },
        ],
      },
    });
    expect(status).toBe(204);
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-14-planner");
    expect(triggered[0]?.payload.message).toContain("opened by bot-guardian");
  });

  it("ensures the project webhook on first contact and keeps going if that fails", async () => {
    const ensureWebhook = vi.fn(async () => {
      throw new Error("hook api down");
    });
    const { status, triggered } = await postHook(
      {
        object_kind: "note",
        user: { username: "alice" },
        project,
        object_attributes: { id: 10, note: "please deepen auth" },
        merge_request: {
          id: 1001,
          iid: 3,
          labels: ["kit::task", "status::ready"],
        },
      },
      { ensureWebhook },
      {
        GITLAB_TOKEN: "test-token",
        GITLAB_HOST: "gitlab.example",
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "rig-token",
        KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
      },
    );
    expect(status).toBe(204);
    expect(ensureWebhook).toHaveBeenCalledWith({
      projectId: "42",
      hookUrl: "https://relay.example/hooks/gitlab",
    });
    expect(triggered).toHaveLength(1);
  });

  it("checks the project webhook once per project, not on every event", async () => {
    const ensureWebhook = vi.fn(async () => undefined);
    const env = {
      GITLAB_TOKEN: "test-token",
      GITLAB_HOST: "gitlab.example",
      RIG_RUNTIME_URL: "https://rig.example",
      RIG_RUNTIME_TOKEN: "rig-token",
      KIT_WEBHOOK_TOKEN: "test-token",
      KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
    };
    const handler = createRelayHandler(env, {
      client: mockRuntimeClient().client,
      ensureWebhook,
    });
    for (let i = 0; i < 3; i++) {
      const { req, res, done } = mockReqRes(
        { object_kind: "push", ref: "refs/tags/v1", project },
        "POST",
        "/hooks/gitlab",
        { "x-gitlab-token": "test-token" },
      );
      await handler(req, res);
      await done;
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(ensureWebhook).toHaveBeenCalledTimes(1);
  });

  it("derives hook URL from Host when KIT_WEBHOOK_URL is unset", async () => {
    const ensureWebhook = vi.fn(async () => undefined);
    const mock = mockRuntimeClient();
    const handler = createRelayHandler(
      {
        GITLAB_TOKEN: "test-token",
        GITLAB_HOST: "gitlab.example",
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "rig-token",
        KIT_WEBHOOK_TOKEN: "test-token",
      },
      {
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
        // No test may reach the network through the description write.
        recordSession: async () => {},
        ensureWebhook,
      },
    );
    const { req, res, done } = mockReqRes(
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
      "POST",
      "/hooks/gitlab",
      {
        host: "kit-relay.example",
        "x-forwarded-proto": "https",
        "x-gitlab-token": "test-token",
      },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(204);
    expect(ensureWebhook).toHaveBeenCalledWith({
      projectId: "42",
      hookUrl: "https://kit-relay.example/hooks/gitlab",
    });
  });

  it("starts nothing on a direct default-branch push", async () => {
    const syncPushFromRef = vi.fn(async () => undefined);
    const { status, triggered, getByName } = await postHook(
      {
        object_kind: "push",
        ref: "refs/heads/master",
        checkout_sha: "deadbeef0123456789abcd",
        after: "deadbeef0123456789abcd",
        project: { id: 42, default_branch: "master" },
      },
      { syncPushFromRef },
    );
    expect(status).toBe(204);
    expect(syncPushFromRef).toHaveBeenCalled();
    expect(triggered).toEqual([]);
    expect(getByName).toEqual([]);
  });

  it("applies fs→GitLab sync on a branch push and does not create a pipeline", async () => {
    const createProjectPipeline = vi.fn(async () =>
      new Response("{}", { status: 201 })
    );
    const syncPushFromRef = vi.fn(async () => undefined);
    const { status, created } = await postHook(
      {
        object_kind: "push",
        ref: "refs/heads/feat/demo",
        checkout_sha: "deadbeef0123456789",
        after: "deadbeef0123456789",
        project,
      },
      { createProjectPipeline, syncPushFromRef },
    );
    expect(status).toBe(204);
    expect(syncPushFromRef).toHaveBeenCalledWith({
      projectId: "42",
      sha: "deadbeef0123456789",
      previousSha: null,
      recordEvent: expect.any(Function),
    });
    expect(createProjectPipeline).not.toHaveBeenCalled();
    expect(created).toEqual([]);
  });

  it("hands the push event's previous SHA to the sync", async () => {
    const syncPushFromRef = vi.fn(async () => undefined);
    const { status } = await postHook(
      {
        object_kind: "push",
        ref: "refs/heads/feat/demo",
        before: "0123456789abcdef0123456789abcdef01234567",
        checkout_sha: "deadbeef0123456789",
        after: "deadbeef0123456789",
        project,
      },
      { syncPushFromRef },
    );
    expect(status).toBe(204);
    expect(syncPushFromRef).toHaveBeenCalledWith({
      projectId: "42",
      sha: "deadbeef0123456789",
      previousSha: "0123456789abcdef0123456789abcdef01234567",
      recordEvent: expect.any(Function),
    });
  });

  it("gates /api/events on the webhook token and returns the ring shape", async () => {
    setRelayObservability(createRelayObservability({ persisted: null }));
    // A ring with nothing queued has caught up, so the table's rows answer.
    const fake: RelayEventLog = {
      append: async () => undefined,
      recent: async () => [
        {
          at: "2026-10-31T03:00:00.000Z",
          kind: "dispatch",
          projectId: "42",
          role: "developer",
          sessionName: "agency-42-3-developer",
        },
      ],
    };
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/", KIT_WEBHOOK_TOKEN: "tok" },
      { eventLog: fake },
    );
    const unauthorized = mockReqRes("", "GET", "/api/events");
    const unauthorizedPromise = handler(unauthorized.req, unauthorized.res);
    const denied = await unauthorized.done;
    await unauthorizedPromise;
    expect(denied.status).toBe(401);

    const { req, res, done } = mockReqRes("", "GET", "/api/events", {
      "x-gitlab-token": "tok",
    });
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(200);
    const body = JSON.parse(String(result.body)) as {
      eventSource: string;
      eventsCaughtUp: boolean;
      events: Array<{ kind: string }>;
    };
    // This ring has recorded nothing, so it has nothing left to write and the
    // table's rows are the honest answer.
    expect(body.eventSource).toBe("postgres");
    expect(body.eventsCaughtUp).toBe(true);
    expect(body.events.map((e) => e.kind)).toEqual(["dispatch"]);
  });

  it("reads the ring while the log is behind it", async () => {
    setRelayObservability(createRelayObservability({ persisted: null }));
    // An append held open stands in for a slow database: the event is in the
    // ring, not yet in the table, and the read must not pretend otherwise.
    let release: (() => void) | undefined;
    const fake: RelayEventLog = {
      append: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      recent: async () => [{ at: "2026-10-31T02:00:00.000Z", kind: "dispatch" }],
    };
    createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/", KIT_WEBHOOK_TOKEN: "tok" },
      { eventLog: fake },
    );
    getRelayObservability().recordEvent({
      kind: "push-sync",
      projectId: "42",
      detail: "just now",
    });
    const read = await getRelayObservability().readEvents(10);
    expect(read).toMatchObject({ eventSource: "memory", caughtUp: false });
    expect(read.events[0]).toMatchObject({
      kind: "push-sync",
      detail: "just now",
    });
    // The append is queued a turn behind recordEvent, so the resolver exists
    // only after it has started.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release?.();
    await getRelayObservability().flushed();
    expect(getRelayObservability().isCaughtUp()).toBe(true);
    // Once the write lands, the same read answers from the table.
    const after = await getRelayObservability().readEvents(10);
    expect(after).toMatchObject({ eventSource: "postgres", caughtUp: true });
  });

  it("falls back to the in-memory ring when there is no event log", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/", KIT_WEBHOOK_TOKEN: "tok" },
      { eventLog: null },
    );
    const { req, res, done } = mockReqRes("", "GET", "/api/events", {
      "x-gitlab-token": "tok",
    });
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(200);
    expect(JSON.parse(String(result.body))).toMatchObject({
      eventSource: "memory",
      events: [],
    });
  });

  it("reuses the ring a previous handler built with the same log", async () => {
    setRelayObservability(createRelayObservability({ persisted: null }));
    const appended: RelayEvent[] = [];
    const first: RelayEventLog = {
      append: async (event) => {
        appended.push(event);
      },
      recent: async () => appended.slice().reverse(),
    };
    const env = {
      RIG_RUNTIME_URL: "https://rig.example/",
      KIT_WEBHOOK_TOKEN: "tok",
    };
    // A second handler in the same process must not replace the ring the first
    // one writes into — every event it recorded would leave the dashboard.
    const firstHandler = createRelayHandler(env, { eventLog: first });
    expect(getRelayObservability().persisted).toBe(first);
    const secondHandler = createRelayHandler(env, { eventLog: first });
    expect(getRelayObservability().persisted).toBe(first);
    createRelayHandler(env);
    expect(getRelayObservability().persisted).toBe(first);

    // Recording through the surviving ring still reaches the first log, which
    // is what the second handler's /api/events read below depends on.
    getRelayObservability().recordEvent({ kind: "dispatch", projectId: "42" });
    expect(getRelayObservability().isCaughtUp()).toBe(false);

    const { req, res, done } = mockReqRes("", "GET", "/api/events", {
      "x-gitlab-token": "tok",
    });
    const handlerPromise = secondHandler(req, res);
    const result = await done;
    await handlerPromise;
    const body = JSON.parse(String(result.body)) as {
      eventSource: string;
      eventsCaughtUp: boolean;
    };
    // The append is still in the queue, so the ring — not the table — is what
    // this read can honestly answer from.
    expect(body).toMatchObject({ eventSource: "memory", eventsCaughtUp: false });
    // And the surviving ring is what reaches the first log.
    await getRelayObservability().flushed();
    expect(appended.map((e) => e.kind)).toEqual(["dispatch"]);
    void firstHandler;
  });

  it("takes an injected log over one built earlier", async () => {
    setRelayObservability(createRelayObservability({ persisted: null }));
    const env = {
      RIG_RUNTIME_URL: "https://rig.example/",
      KIT_WEBHOOK_TOKEN: "tok",
    };
    const first: RelayEventLog = {
      append: async () => undefined,
      recent: async () => [],
    };
    createRelayHandler(env, { eventLog: first });
    expect(getRelayObservability().persisted).toBe(first);
    // A named log is a request, not a hint to keep someone else's ring.
    const other: RelayEventLog = {
      append: async () => undefined,
      recent: async () => [],
    };
    createRelayHandler(env, { eventLog: other });
    expect(getRelayObservability().persisted).toBe(other);
  });

  it("ignores tag pushes", async () => {
    const syncPushFromRef = vi.fn(async () => undefined);
    const tag = await postHook(
      {
        object_kind: "push",
        ref: "refs/tags/v1.0.0",
        checkout_sha: "deadbeef0123456789",
        project,
      },
      { syncPushFromRef },
    );
    expect(tag.status).toBe(204);
    expect(syncPushFromRef).not.toHaveBeenCalled();
  });

  it("hands a deleted-branch push to the sync as an unresolved range", async () => {
    const syncPushFromRef = vi.fn(async () => undefined);
    const deleted = await postHook(
      {
        object_kind: "push",
        ref: "refs/heads/gone",
        before: "0123456789abcdef0123456789abcdef01234567",
        after: "0000000000000000000000000000000000000000",
        checkout_sha: null,
        project,
      },
      { syncPushFromRef },
    );
    expect(deleted.status).toBe(204);
    expect(syncPushFromRef).toHaveBeenCalledWith({
      projectId: "42",
      sha: null,
      previousSha: "0123456789abcdef0123456789abcdef01234567",
      recordEvent: expect.any(Function),
    });
  });

  it("acks a push before the sync and only logs a failed sync", async () => {
    const { status, body } = await postHook(
      {
        object_kind: "push",
        ref: "refs/heads/main",
        checkout_sha: "abc123",
        after: "abc123",
        project,
      },
      {
        syncPushFromRef: async () => {
          throw new Error("update MR failed");
        },
      },
    );
    // Acked before the sync ran: GitLab never retries a 500, and a sync that
    // holds the delivery open delays every hook queued behind it.
    expect(status).toBe(204);
    expect(body).toBe("");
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

  it("a connection without issue pipelines acks an issue event and starts nothing", async () => {
    const createProjectPipeline = vi.fn(async () =>
      new Response('{"id":1}', { status: 201 })
    );
    const { status, created } = await postHook(
      {
        object_kind: "issue",
        project,
        object_attributes: { action: "open", iid: 9 },
      },
      { createProjectPipeline, issuePipelines: false },
    );
    expect(status).toBe(204);
    expect(createProjectPipeline).not.toHaveBeenCalled();
    expect(created).toEqual([]);
  });

  it("an issue written by an access-token bot starts no pipeline", async () => {
    // The pair that matters: the write happens, the pipeline does not.
    const createProjectPipeline = vi.fn(async () =>
      new Response('{"id":1}', { status: 201 })
    );
    const { status, created, getByName } = await postHook(
      {
        object_kind: "issue",
        user: { username: "group_365_bot_9f2c" },
        project,
        object_attributes: { action: "update", iid: 5 },
      },
      { createProjectPipeline },
    );
    expect(status).toBe(204);
    expect(createProjectPipeline).not.toHaveBeenCalled();
    expect(created).toEqual([]);
    expect(getByName).toEqual([]);
  });

    it("drops a bot note that names no role before the runtime check", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = createRelayHandler({
      GITLAB_TOKEN: "test-token",
      GITLAB_HOST: "gitlab.example",
      KIT_WEBHOOK_TOKEN: "test-token",
    });
    const { req, res, done } = mockReqRes(
      {
        object_kind: "note",
        user: { id: 8, username: "bot-tester" },
        project,
        object_attributes: {
          id: 11,
          note: "Checked and fine: nothing to change here.",
        },
        merge_request: {
          id: 1001,
          iid: 3,
          labels: ["kit::task", "status::ready"],
        },
      },
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "test-token" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(204);
    // A bot note that names no role dispatches nothing, so a relay with no Rig
    // owes it neither a dispatch nor an error.
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("acks, then logs, when Rig env is missing", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = createRelayHandler({
      GITLAB_TOKEN: "test-token",
      GITLAB_HOST: "gitlab.example",
      KIT_WEBHOOK_TOKEN: "test-token",
    });
    const { req, res, done } = mockReqRes(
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
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "test-token" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(204);
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining("RIG_RUNTIME_URL"),
    );
    errSpy.mockRestore();
  });

  it("acks, then logs, when the Rig trigger fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = mockRuntimeClient().client;
    client.trigger = async () => {
      throw new Error("rig down");
    };
    const { status } = await postHook(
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
    expect(status).toBe(204);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("rig down"));
    errSpy.mockRestore();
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

describe("makeTrigger", () => {
  async function capture(input: TriggerInput): Promise<Record<string, string>> {
    const calls: Array<{ init?: RequestInit }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push({ init });
      return new Response(JSON.stringify({ ok: true, session: "s" }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const trigger = makeTrigger({
        RIG_RUNTIME_URL: "https://rig.example",
        GITLAB_WEBHOOK_TOKEN: "hook",
      });
      await trigger(input);
    } finally {
      globalThis.fetch = original;
    }
    return calls[0]?.init?.headers as Record<string, string>;
  }

  it("forwards session env as the x-kit-session-env header", async () => {
    const headers = await capture({
      agent: "agency-documenter",
      sessionName: "agency-42-1-documenter",
      payload: { message: "hi" },
      env: { GITLAB_TOKEN: "doc-pat" },
    });
    expect(headers["x-kit-session-env"]).toBe(
      JSON.stringify({ GITLAB_TOKEN: "doc-pat" }),
    );
    expect(headers["x-gitlab-token"]).toBe("hook");
  });

  it("omits the session env header without env", async () => {
    const headers = await capture({
      agent: "agency-documenter",
      sessionName: "agency-42-1-documenter",
      payload: { message: "hi" },
    });
    expect(headers["x-kit-session-env"]).toBeUndefined();
  });

  it("forwards the clone depth as the workdirDepth query param", async () => {
    const urls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ ok: true, session: "s" }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const trigger = makeTrigger({
        RIG_RUNTIME_URL: "https://rig.example",
        GITLAB_WEBHOOK_TOKEN: "hook",
      });
      await trigger({
        agent: "agency-janitor",
        sessionName: "agency-42-3-janitor",
        payload: { message: "survey" },
        workdirClone: "https://gitlab.example/g/p.git",
        workdirRef: "main",
        workdirDepth: "0",
      });
    } finally {
      globalThis.fetch = original;
    }
    const url = new URL(urls[0]!);
    expect(url.searchParams.get("workdirClone")).toBe(
      "https://gitlab.example/g/p.git",
    );
    expect(url.searchParams.get("workdirRef")).toBe("main");
    expect(url.searchParams.get("workdirDepth")).toBe("0");
  });
});

describe("createRelayHandler — operator subscriptions", () => {
  const project = { id: 42, default_branch: "main" };
  const subscription = {
    ownerSession: "agency-operator-chat1",
    conversationId: "chat1",
    projectId: "42",
    object: "pipeline" as const,
    createdAt: "2026-10-14T00:00:00Z",
  };

  function pipelineEvent(username?: string) {
    return {
      object_kind: "pipeline",
      project,
      ...(username ? { user: { username } } : {}),
      object_attributes: {
        id: 1234,
        pipeline_id: 1234,
        status: "failed",
        ref: "main",
        url: "https://gitlab.example/slopkit/g/pipelines/1234",
      },
    };
  }

  it("prompts the subscribed session on a matching pipeline", async () => {
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    const { status, created } = await postHook(pipelineEvent("alice"), {
      readSubscriptions: async () => [subscription],
      promptOperator,
    });
    expect(status).toBe(204);
    expect(created).toEqual([]);
    expect(promptOperator).toHaveBeenCalledTimes(1);
    const call = promptOperator.mock.calls[0]?.[0];
    expect(call.session).toBe("agency-operator-chat1");
    expect(call.prompt).toContain("pipeline #1234");
    expect(call.prompt).toContain("failed");
    expect(call.prompt).toContain("https://gitlab.example/slopkit/g/pipelines/1234");
    expect(call.prompt).toContain("(42)");
    expect(call.prompt).toContain("Ref: main");
  });

  it("does not prompt when no subscription matches", async () => {
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    const { status } = await postHook(pipelineEvent("alice"), {
      readSubscriptions: async () => [{ ...subscription, projectId: "99" }],
      promptOperator,
    });
    expect(status).toBe(204);
    expect(promptOperator).not.toHaveBeenCalled();
  });

  it("skips with a log and no create when the session is absent", async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    try {
      const { status, created, getByName } = await postHook(pipelineEvent("alice"), {
        readSubscriptions: async () => [subscription],
      });
      expect(status).toBe(204);
      expect(created).toEqual([]);
      expect(getByName).toEqual(["agency-operator-chat1"]);
      expect(logs.join("\n")).toContain(
        "subscription skipped session=agency-operator-chat1 (not created)",
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("resumes a stopped session before prompting it", async () => {
    const existing = session({
      id: "sess-op",
      name: "agency-operator-chat1",
      agent: "agency-operator",
      status: "stopped",
    });
    const { status, resumed, prompted } = await postHook(
      pipelineEvent("alice"),
      { readSubscriptions: async () => [subscription] },
      undefined,
      [existing],
    );
    expect(status).toBe(204);
    expect(resumed).toEqual(["sess-op"]);
    expect(prompted).toHaveLength(1);
    expect(prompted[0]?.id).toBe("sess-op");
  });

  it("never prompts for a bot actor", async () => {
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    const { status } = await postHook(pipelineEvent("bot-operator"), {
      readSubscriptions: async () => [subscription],
      promptOperator,
    });
    expect(status).toBe(204);
    expect(promptOperator).not.toHaveBeenCalled();
  });

  it("never prompts for GitLab's access-token bot user", async () => {
    // The actor a relay-API-driven push actually re-delivers as: the trailing
    // token hash defeats the bare `group_\d+_bot` form.
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    const { status } = await postHook(
      pipelineEvent("group_365_bot_1127881aa895c717af87862a9d5226c2"),
      {
        readSubscriptions: async () => [subscription],
        promptOperator,
      },
    );
    expect(status).toBe(204);
    expect(promptOperator).not.toHaveBeenCalled();
  });

  it("prompts each matched session even when one prompt fails", async () => {
    const promptOperator = vi.fn(async (opts: { session: string; prompt: string }) => {
      if (opts.session === "agency-operator-bad") throw new Error("boom");
      return true;
    });
    const { status } = await postHook(pipelineEvent("alice"), {
      readSubscriptions: async () => [
        { ...subscription, ownerSession: "agency-operator-bad" },
        { ...subscription, ownerSession: "agency-operator-chat1" },
      ],
      promptOperator,
    });
    expect(status).toBe(204);
    expect(promptOperator).toHaveBeenCalledTimes(2);
  });

  it("prompts for a human actor (the guard is the actor, not the kind)", async () => {
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    await postHook(pipelineEvent("alice"), {
      readSubscriptions: async () => [subscription],
      promptOperator,
    });
    expect(promptOperator).toHaveBeenCalledTimes(1);
  });

  it("rides the MR dispatch for a subscribed merge_request update", async () => {
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    const { status, created, triggered } = await postHook(
      {
        object_kind: "merge_request",
        project,
        user: { username: "alice" },
        object_attributes: {
          action: "update",
          id: 3001,
          iid: 12,
          target_branch: "main",
          labels: [{ title: "kit::task" }, { title: "status::ready" }],
          url: "https://gitlab.example/g/p/-/merge_requests/12",
        },
        changes: {
          labels: {
            previous: [{ title: "status::draft" }],
            current: [
              { title: "kit::task" },
              { title: "status::ready" },
            ],
          },
        },
      },
      {
        readSubscriptions: async () => [{ ...subscription, object: "mr" }],
        promptOperator,
      },
    );
    expect(status).toBe(204);
    // One operator prompt, and the MR path still dispatches one session.
    expect(promptOperator).toHaveBeenCalledTimes(1);
    expect(created).toEqual([]);
    expect(triggered.map((t) => t.sessionName)).toEqual(["agency-42-12-developer"]);
    expect(String(triggered[0]?.payload.message)).toContain("Subscribed event:");
    expect(String(triggered[0]?.payload.message)).toContain("MR !12");
    // The operator's own prompt carries the facts, not (unknown) placeholders.
    const opPrompt = promptOperator.mock.calls[0]?.[0].prompt ?? "";
    expect(opPrompt).toContain("MR !12");
    expect(opPrompt).toContain("update");
    expect(opPrompt).toContain("Ref: main");
    expect(opPrompt).not.toContain("Ref: (unknown)");
  });

  it("prompts the operator on a subscribed merge without touching the mechanical dispatch", async () => {
    // The human asked for a merge to still produce a line. It does, as the
    // operator's own prompt; the wipe/documenter dispatch stays mechanical and
    // does not carry a "decide whether to act" block.
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    const { status, triggered } = await postHook(
      {
        object_kind: "merge_request",
        project,
        user: { username: "alice" },
        object_attributes: {
          action: "merge",
          id: 3002,
          iid: 13,
          title: "task: demo",
          labels: [{ title: "kit::task" }],
        },
      },
      {
        readSubscriptions: async () => [{ ...subscription, object: "mr" }],
        promptOperator,
      },
    );
    expect(status).toBe(204);
    expect(promptOperator).toHaveBeenCalledTimes(1);
    expect(promptOperator.mock.calls[0]?.[0].prompt).toContain("MR !13");
    // The merge path dispatches nobody now; the operator's prompt is the only
    // line a subscription adds.
    expect(triggered).toEqual([]);
  });

  it("does not prepend the subscription block to a scaffolder split prompt", async () => {
    const promptOperator = vi.fn(async (_opts: { session: string; prompt: string }) => true);
    const { triggered } = await postHook(
      {
        object_kind: "merge_request",
        project,
        user: { username: "alice" },
        object_attributes: {
          action: "merge",
          id: 3003,
          iid: 14,
          title: "spec: thing",
          labels: [{ title: "kit::spec" }],
        },
      },
      {
        readSubscriptions: async () => [{ ...subscription, object: "mr" }],
        promptOperator,
      },
    );
    expect(promptOperator).toHaveBeenCalledTimes(1);
    const split = triggered.find((t) =>
      t.sessionName?.endsWith("scaffolder")
    );
    // A scripted instruction must not open with "decide whether to act".
    expect(String(split?.payload.message)).not.toContain("Subscribed event:");
    expect(String(split?.payload.message)).toContain("spec_split_to_plans");
  });
});


// ---------------------------------------------------------------------------
// The operator start panel's routes (auth, start, lists, readiness).
// ---------------------------------------------------------------------------

describe("createRelayHandler — refused webhooks are named", () => {
  const refusedEvents = () =>
    getRelayObservability().events(50).filter((e) => e.kind === "webhook_refused");

  it("records a too-large delivery with its event kind and size", async () => {
    const handler = createRelayHandler({ KIT_WEBHOOK_TOKEN: "t" }, {});
    const { req, res, done } = mockReqRes("{}", "POST", "/hooks/gitlab", {
      "x-gitlab-token": "t",
      "x-gitlab-event": "Merge Request Hook",
      "content-length": String(5 * 1024 * 1024),
    });
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(400);
    expect(refusedEvents()).toEqual([
      expect.objectContaining({
        ok: false,
        reason: "body too large",
        detail: `400 body too large (Merge Request Hook, ${5 * 1024 * 1024} bytes)`,
      }),
    ]);
  });

  it("names the merge request of a parsed delivery it could not handle", async () => {
    const handler = createRelayHandler({ KIT_WEBHOOK_TOKEN: "t" }, {});
    const { req, res, done } = mockReqRes(
      { object_kind: "merge_request", object_attributes: { iid: 7 } },
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "t", "x-gitlab-event": "Merge Request Hook" },
    );
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(500);
    expect(refusedEvents()).toEqual([
      expect.objectContaining({
        mrIid: 7,
        reason: "project id missing object_kind=merge_request",
      }),
    ]);
  });

  it("records a refused token without reading the body", async () => {
    const handler = createRelayHandler({ KIT_WEBHOOK_TOKEN: "t" }, {});
    const { req, res, done } = mockReqRes("{}", "POST", "/hooks/gitlab", {
      "x-gitlab-token": "wrong",
      "x-gitlab-event": "Note Hook",
    });
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(401);
    expect(refusedEvents()).toHaveLength(1);
    expect(refusedEvents()[0]?.detail).toContain("401");
  });
});


describe("createRelayHandler — webhook body limits", () => {
  it("accepts a merge request event whose description repeats past 64 KB", async () => {
    // GitLab sends the description in `object_attributes` and again in
    // `changes`; agent-written descriptions of 20-25 KB made 65-78 KB events
    // that the relay answered 400 and dropped.
    const description = "d".repeat(40_000);
    const { status, body } = await postHook({
      object_kind: "merge_request",
      project: { id: 42, path_with_namespace: "group/project" },
      object_attributes: {
        action: "update",
        id: 2101,
        iid: 21,
        description,
        labels: [{ title: "kit::task" }],
      },
      changes: { description: { previous: description, current: description } },
    });
    expect(status).toBeLessThan(400);
    expect(body).not.toContain("too large");
  });
});

describe("createRelayHandler — the human question label", () => {
  const project = {
    id: 42,
    path_with_namespace: "group/project",
    default_branch: "main",
  };

  function questionEvent(
    action: string,
    previous: string[],
    current: string[],
    actor = "wito",
  ) {
    return {
      object_kind: "merge_request",
      user: { username: actor },
      project,
      object_attributes: {
        action,
        id: 2003,
        iid: 10,
        title: "Lower timeout",
        labels: current.map((title) => ({ title })),
      },
      changes: {
        labels: {
          previous: previous.map((title) => ({ title })),
          current: current.map((title) => ({ title })),
        },
      },
    };
  }

  it("wakes the state role when a person clears human::question", async () => {
    const { triggered } = await postHook(
      questionEvent(
        "update",
        ["kit::task", "status::ready", "human::question"],
        ["kit::task", "status::ready"],
      ),
    );
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-10-developer");
    expect(String(triggered[0]?.payload.message)).toContain(
      "human::question cleared",
    );
  });

  it("does not wake when the relay clears its own label after a reply", async () => {
    const { triggered } = await postHook(
      questionEvent(
        "update",
        ["kit::task", "status::ready", "human::question"],
        ["kit::task", "status::ready"],
        "kit-relay",
      ),
    );
    expect(triggered).toEqual([]);
  });

  it("does not wake when an agent adds the label", async () => {
    const { triggered } = await postHook(
      questionEvent(
        "update",
        ["kit::task", "status::ready"],
        ["kit::task", "status::ready", "human::question"],
        "bot-developer",
      ),
    );
    expect(triggered).toEqual([]);
  });

  it("clears human::question when a human replies, then wakes the role", async () => {
    const written: string[][] = [];
    const deps = {
      readMr: async () => ({
        id: 2003,
        state: "open",
        labels: ["kit::task", "status::ready", "human::question"],
      }),
      writeMrLabels: async (opts: { labels: string[] }) => {
        written.push(opts.labels);
      },
    } satisfies RelayDeps;
    const { triggered } = await postHook({
      object_kind: "note",
      user: { username: "wito" },
      project,
      merge_request: {
        id: 2003,
        iid: 10,
        title: "Lower timeout",
        state: "opened",
        labels: [{ title: "kit::task" }, { title: "status::ready" }, {
          title: "human::question",
        }],
      },
      object_attributes: {
        id: 61,
        note: "Use Postgres, not SQLite.",
        noteable_type: "MergeRequest",
      },
    }, deps);
    expect(written).toEqual([["kit::task", "status::ready"]]);
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-10-developer");
    expect(String(triggered[0]?.payload.message)).toContain("Use Postgres");
  });
});

describe("createRelayHandler — an operator mention dispatches the role it names", () => {
  const project = {
    id: 42,
    path_with_namespace: "slopkit/agency",
    default_branch: "main",
  };
  const OPERATOR_ID = 7;
  // Mirrors `postHook`'s default env plus the operator PAT, so the resolver
  // under test is the real one with only the HTTP read stubbed.
  const env = {
    GITLAB_TOKEN: "test-token",
    GITLAB_HOST: "gitlab.example",
    RIG_RUNTIME_URL: "https://rig.example",
    RIG_RUNTIME_TOKEN: "rig-token",
    KIT_WEBHOOK_TOKEN: "test-token",
    KIT_TOKEN_OPERATOR: "operator-pat",
  };

  function noteEvent(
    body: string,
    opts: {
      user?: { id?: number; username?: string };
      labels?: string[];
      state?: string;
    } = {},
  ) {
    return {
      object_kind: "note",
      user: opts.user ?? { id: OPERATOR_ID, username: "bot-operator" },
      project,
      merge_request: {
        id: 3001,
        iid: 21,
        title: "Allow the operator to dispatch an agent",
        state: opts.state ?? "opened",
        labels: (opts.labels ?? ["kit::task", "status::ready"]).map((title) => ({
          title,
        })),
      },
      object_attributes: {
        id: 90,
        note: body,
        noteable_type: "MergeRequest",
      },
    };
  }

  /** A stub `/user` read, counted so the cache is visible. */
  function identity(read: ReturnType<typeof vi.fn>, logs: string[] = []) {
    return createOperatorIdentity({
      env,
      fetch: read as unknown as typeof fetch,
      log: (message) => logs.push(message),
    }).isOperator;
  }

  function operatorUser(id = OPERATOR_ID) {
    return vi.fn(async () =>
      new Response(JSON.stringify({ id, username: "bot-operator" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
  }

  /**
   * The real preflight decision over a fixture, so the test exercises the latch
   * the mention has to get past — not a stub that always says yes.
   */
  function preflightOver(fixture: {
    notes?: Parameters<typeof decidePreflight>[0]["notes"];
    labelEvents?: Parameters<typeof decidePreflight>[0]["labelEvents"];
  }) {
    return async (work: AgentWork): Promise<PreflightDecision> =>
      decidePreflight({
        role: work.role,
        mr: {
          title: "Allow the operator to dispatch an agent",
          labels: ["kit::task", "status::ready"],
          description: "The operator cannot start an agent.",
        },
        notes: fixture.notes ?? [],
        commits: [],
        labelEvents: fixture.labelEvents ?? [],
        baseMessage: work.message,
        requestedByOperator: work.requestedByOperator,
      });
  }

  const developerNote = {
    id: 61,
    body: "Implementation done. Status → ready-for-review.",
    createdAt: "2026-11-12T16:00:00Z",
    author: "bot-developer",
  };

  it("wakes a role that already posted, and says the operator asked", async () => {
    const { status, triggered } = await postHook(
      noteEvent("@bot-developer retry the failing test"),
      {
        isOperatorActor: identity(operatorUser()),
        preflight: preflightOver({ notes: [developerNote] }),
      },
      env,
    );

    expect(status).toBe(204);
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-21-developer",
    ]);
    const message = String(triggered[0]?.payload.message);
    expect(message).toContain("The operator asked for this run");
    expect(message).toContain("note #61");
    expect(message).toContain("The operator cannot start an agent.");
  }, 30_000);

  it("wakes a role that never ran as a first run", async () => {
    const { triggered } = await postHook(
      noteEvent("@bot-developer retry the failing test"),
      {
        isOperatorActor: identity(operatorUser()),
        preflight: preflightOver({}),
      },
      env,
    );

    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-21-developer",
    ]);
    expect(String(triggered[0]?.payload.message)).toContain(
      "First run for this role",
    );
  }, 30_000);

  it("dispatches nothing for a note with no kit mention", async () => {
    const { triggered, created } = await postHook(
      noteEvent("please look at this tomorrow"),
      { isOperatorActor: identity(operatorUser()) },
      env,
    );

    expect(triggered).toEqual([]);
    expect(created).toEqual([]);
  });

  it("never dispatches the operator from its own note", async () => {
    const { triggered } = await postHook(
      noteEvent("@bot-operator take a look"),
      { isOperatorActor: identity(operatorUser()) },
      env,
    );

    expect(triggered).toEqual([]);
  });

  it("dispatches only the other role when the note names both", async () => {
    const { triggered, created } = await postHook(
      noteEvent("@bot-operator please have @bot-reviewer look again"),
      { isOperatorActor: identity(operatorUser()) },
      env,
    );

    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-21-reviewer",
    ]);
    // The operator is conversation-scoped, so its wake would be a create, not a
    // trigger: `created` is where a leaked operator dispatch shows up.
    expect(created.map((c) => c.name)).not.toContain("agency-operator-21-42");
    expect(created).toEqual([]);
  });

  it("wakes the role and leaves human::question set", async () => {
    const written: string[][] = [];
    const { triggered } = await postHook(
      noteEvent("@bot-developer retry", {
        labels: ["kit::task", "status::ready", "human::question"],
      }),
      {
        isOperatorActor: identity(operatorUser()),
        // Without the read the clear path cannot get past its own guard, so the
        // write spy would stay empty however the code behaves. The stub makes
        // the assertion discriminate.
        readMr: async () => ({
          id: 3001,
          state: "open",
          labels: ["kit::task", "status::ready", "human::question"],
        }),
        writeMrLabels: async (opts: { labels: string[] }) => {
          written.push(opts.labels);
        },
      },
      env,
    );

    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-21-developer",
    ]);
    expect(written).toEqual([]);
  }, 30_000);

  it("still drops an access-token bot note naming roles", async () => {
    const { triggered, created } = await postHook(
      noteEvent("@bot-developer retry", {
        user: { id: 9, username: "group_365_bot_fcdbfc2d" },
      }),
      { isOperatorActor: identity(operatorUser()) },
      env,
    );

    expect(triggered).toEqual([]);
    expect(created).toEqual([]);
  });

  it("still drops a bot-* role note naming roles", async () => {
    const { triggered } = await postHook(
      noteEvent("@bot-developer take over", {
        user: { id: 8, username: "bot-tester" },
      }),
      { isOperatorActor: identity(operatorUser()) },
      env,
    );

    expect(triggered).toEqual([]);
  });

  it("drops a note that claims the operator's username under another id", async () => {
    const { triggered, created } = await postHook(
      noteEvent("@bot-developer retry", {
        user: { id: 99, username: "bot-operator" },
      }),
      { isOperatorActor: identity(operatorUser()) },
      env,
    );

    expect(triggered).toEqual([]);
    expect(created).toEqual([]);
  });

  it("fails closed with no operator token, and logs the reason", async () => {
    const logs: string[] = [];
    const read = operatorUser();
    const { triggered } = await postHook(
      noteEvent("@bot-developer retry"),
      {
        isOperatorActor: createOperatorIdentity({
          env: { ...env, KIT_TOKEN_OPERATOR: "" },
          fetch: read as unknown as typeof fetch,
          log: (message) => logs.push(message),
        }).isOperator,
      },
      env,
    );

    expect(triggered).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("KIT_TOKEN_OPERATOR unset");
    expect(logs.join("\n")).not.toContain("operator-pat");
  });

  it("retries the identity read after a failure instead of caching it", async () => {
    const read = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 502 }))
      .mockResolvedValue(
        new Response(JSON.stringify({ id: OPERATOR_ID }), { status: 200 }),
      );
    const isOperatorActor = identity(read);

    const first = await postHook(
      noteEvent("@bot-developer retry"),
      { isOperatorActor },
      env,
    );
    expect(first.triggered).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);

    const second = await postHook(
      noteEvent("@bot-developer retry"),
      { isOperatorActor },
      env,
    );
    expect(read).toHaveBeenCalledTimes(2);
    expect(second.triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-21-developer",
    ]);
  }, 30_000);

  it("keeps the latch for a human mention of a role that already posted", async () => {
    const { triggered } = await postHook(
      noteEvent("@bot-developer take another look", {
        user: { id: 5, username: "alice" },
      }),
      {
        isOperatorActor: identity(operatorUser()),
        preflight: preflightOver({ notes: [developerNote] }),
      },
      env,
    );

    expect(triggered).toEqual([]);
  });

  it("records the operator reason on the dispatch event", async () => {
    await postHook(
      noteEvent("@bot-developer retry"),
      { isOperatorActor: identity(operatorUser()) },
      env,
    );

    const event = getRelayObservability().events(50).find((e) =>
      e.mrIid === 21 && e.role === "developer" && e.kind === "dispatch"
    );
    expect(event?.reason).toBe("operator_note");
  }, 30_000);
});

describe("createRelayHandler — a merge clears the status label", () => {
  const project = {
    id: 42,
    path_with_namespace: "group/project",
    default_branch: "main",
  };

  function mrEvent(
    action: string,
    labels: string[],
    attrs: Record<string, unknown> = {},
  ) {
    return {
      object_kind: "merge_request",
      user: { username: "wito" },
      project,
      object_attributes: {
        action,
        id: 2003,
        iid: 10,
        title: "Lower timeout",
        labels: labels.map((title) => ({ title })),
        ...attrs,
      },
    };
  }

  /**
   * Deps whose MR read answers with `read`: the webhook snapshot is stale by
   * the time the strip runs, so the read is what it must believe.
   */
  function stripDeps(read: string[] | (() => Promise<string[]>)) {
    const written: string[][] = [];
    const deps = {
      readMr: async () => ({
        id: 2003,
        state: "merged",
        labels: typeof read === "function" ? await read() : read,
      }),
      writeMrLabels: async (opts: { labels: string[] }) => {
        written.push(opts.labels);
      },
    } satisfies RelayDeps;
    return { deps, written };
  }

  it("writes the label list back without its statuses", async () => {
    const { deps, written } = stripDeps([
      "kit::task",
      "status::deploy-approved",
    ]);
    const { status, triggered } = await postHook(
      mrEvent("merge", ["kit::task", "status::deploy-approved"], {
        state: "merged",
      }),
      deps,
    );
    expect(status).toBe(204);
    expect(written).toEqual([["kit::task"]]);
    // No wake rides the merge any more, and the strip still runs before it
    // would have.
    expect(triggered).toEqual([]);
  });

  it("believes the re-read over the stale webhook snapshot", async () => {
    const { deps, written } = stripDeps([
      "kit::task",
      "status::deploy-approved",
    ]);
    await postHook(
      // The snapshot still carries the status the strip must not trust.
      mrEvent("merge", ["kit::task"], { merged_at: "2026-11-05T19:28:21Z" }),
      deps,
    );
    expect(written).toEqual([["kit::task"]]);
  });

  it("leaves a closed MR's status alone", async () => {
    const { deps, written } = stripDeps(["kit::task", "status::blocked"]);
    await postHook(
      mrEvent("close", ["kit::task", "status::blocked"], { state: "closed" }),
      deps,
    );
    expect(written).toEqual([]);
  });

  it("writes nothing when the merged MR carries no status", async () => {
    const { deps, written } = stripDeps(["kit::task"]);
    await postHook(mrEvent("merge", ["kit::task"], { state: "merged" }), deps);
    expect(written).toEqual([]);
  });

  it("also clears an open human::question on a merged MR", async () => {
    const { deps, written } = stripDeps(["kit::task", "human::question"]);
    await postHook(
      mrEvent("merge", ["kit::task", "human::question"], { state: "merged" }),
      deps,
    );
    expect(written).toEqual([["kit::task"]]);
  });

  it("keeps the merge delivered when the label read or write fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { deps } = stripDeps(async () => {
        throw new Error("502 from GitLab");
      });
      const { status, triggered } = await postHook(
        mrEvent("merge", ["kit::task", "status::deploy-approved"], {
          state: "merged",
        }),
        deps,
      );
      expect(status).toBe(204);
      expect(triggered).toEqual([]);
      const logged = error.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(logged).toContain("merge live-work labels not cleared");
    } finally {
      error.mockRestore();
    }
  });
});

describe("createRelayHandler — pipeline wakes", () => {
  const project = {
    id: 42,
    path_with_namespace: "group/project",
    default_branch: "main",
  };

  function pipelineEvent(status: string, mrIid = 12) {
    return {
      object_kind: "pipeline",
      project,
      ref: `refs/merge-requests/${mrIid}/head`,
      object_attributes: { id: 900, status },
    };
  }

  function pipelineDeps(
    labels: string[],
    pipelines: Array<{ status: string }>,
  ): RelayDeps {
    return {
      readMr: async () => ({ id: 7712, labels, state: "open" }),
      readMrPipelines: async () => pipelines,
    };
  }

  it("wakes the developer to merge when green and deploy-approved", async () => {
    const { triggered } = await postHook(
      pipelineEvent("success"),
      pipelineDeps(
        ["kit::task", "status::deploy-approved"],
        [{ status: "success" }],
      ),
    );
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-12-developer");
    expect(String(triggered[0]?.payload.message)).toContain("is green");
  });

  it("wakes the janitor, not the developer, to merge a green refactor", async () => {
    const { triggered } = await postHook(
      pipelineEvent("success"),
      pipelineDeps(
        ["kit::refactor", "status::deploy-approved"],
        [{ status: "success" }],
      ),
    );
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-12-janitor");
    expect(String(triggered[0]?.payload.message)).toContain("mr_merge");
  });

  it("does not wake on green before deploy-approval", async () => {
    const { triggered } = await postHook(
      pipelineEvent("success"),
      pipelineDeps(["kit::task", "status::ready-for-review"], [
        { status: "success" },
      ]),
    );
    expect(triggered).toEqual([]);
  });

  it("wakes the developer on a failure", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(["kit::task", "status::in-progress"], [{ status: "failed" }]),
    );
    expect(triggered).toHaveLength(1);
    expect(String(triggered[0]?.payload.message)).toContain("pipeline failed");
  });

  it("wakes the developer on a failure while the MR still says ready", async () => {
    // !244's own case: the developer implements at `status::ready`.
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(["kit::task", "status::ready"], [{ status: "failed" }]),
    );
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-12-developer");
  });

  it("wakes the janitor on a refactor failure", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(["kit::refactor", "status::ready"], [{ status: "failed" }]),
    );
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-12-janitor");
    expect(String(triggered[0]?.payload.message)).toContain("push");
  });

  it("wakes the guardian on a protector failure, with no push advice", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(
        ["kit::spec", "kit::protector", "status::in-progress"],
        [{ status: "failed" }],
      ),
    );
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-12-guardian");
    const message = String(triggered[0]?.payload.message);
    expect(message).toContain("mr_ask_human");
    expect(message).not.toContain("push");
  });

  it("wakes nobody for a docs failure that is still being written", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(
        ["kit::docs", "status::in-progress"],
        [{ status: "failed" }],
      ),
    );
    expect(triggered).toEqual([]);
  });

  it("wakes nobody on a failed docs MR with no merge step yet", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(
        ["kit::docs", "status::ready-for-review"],
        [{ status: "failed" }],
      ),
    );
    expect(triggered).toEqual([]);
  });

  it("wakes the documenter on a failed docs MR the documenter may merge", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(["kit::docs", "status::approved"], [{ status: "failed" }]),
    );
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-12-documenter",
    ]);
    const message = String(triggered[0]?.payload.message);
    expect(message).toContain("!12");
    expect(message).toContain("pipeline failed");
    expect(message).toContain("mr_ask_human");
  });

  it("lets that docs wake through the real latch the documenter closed on itself", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      {
        ...pipelineDeps(
          ["kit::docs", "status::approved"],
          [{ status: "failed" }],
        ),
        // The real preflight decision over the `!239` fixture: the documenter
        // promised a merge, no human wrote since, and the pipeline then broke.
        preflight: async (work) =>
          decidePreflight({
            role: work.role,
            mr: {
              title: "docs: relay table",
              labels: ["kit::docs", "status::approved"],
              description: "",
            },
            notes: [{
              id: 1,
              body: "Merging once its pipeline is green.",
              createdAt: "2026-11-19T06:36:42Z",
              author: "bot-documenter",
            }],
            commits: [],
            baseMessage: work.message,
            labelEvents: [],
            pipelineResult: work.pipelineResult,
          }),
      },
    );
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-12-documenter",
    ]);
    expect(String(triggered[0]?.payload.message)).toContain(
      "A pipeline result arrived since then",
    );
  });

  it("wakes a developer who already posted when a code MR goes red", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed", 14),
      {
        ...pipelineDeps(["kit::task", "status::in-progress"], [
          { status: "failed" },
        ]),
        preflight: async (work) =>
          decidePreflight({
            role: work.role,
            mr: {
              title: "Add the relay table",
              labels: ["kit::task", "status::in-progress"],
              description: "",
            },
            notes: [{
              id: 4,
              body: "Pushed the fix; waiting on CI.",
              createdAt: "2026-11-19T06:36:42Z",
              author: "bot-developer",
            }],
            commits: [],
            baseMessage: work.message,
            labelEvents: [],
            pipelineResult: work.pipelineResult,
          }),
      },
    );
    expect(triggered.map((t) => t.sessionName)).toEqual([
      "agency-42-14-developer",
    ]);
    expect(String(triggered[0]?.payload.message)).toContain(
      "A pipeline result arrived since then",
    );
  });

  it("gives a docs MR the same cap wake as a work MR", async () => {
    // A second MR: the cap is remembered per merge request for the life of the
    // relay process, so one MR's cap wake cannot stand in for another's.
    const { triggered } = await postHook(
      pipelineEvent("failed", 13),
      pipelineDeps(["kit::docs", "status::approved"], [
        { status: "failed" },
        { status: "failed" },
        { status: "failed" },
      ]),
    );
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.sessionName).toBe("agency-42-13-documenter");
    const message = String(triggered[0]?.payload.message);
    expect(message).toContain("mr_ask_human");
    expect(message).not.toContain("Fix it");
  });

  it("stops the fix loop at the consecutive-failure cap", async () => {
    const { triggered } = await postHook(
      pipelineEvent("failed"),
      pipelineDeps(["kit::task", "status::in-progress"], [
        { status: "failed" },
        { status: "failed" },
        { status: "failed" },
      ]),
    );
    expect(triggered).toHaveLength(1);
    expect(String(triggered[0]?.payload.message)).toContain("mr_ask_human");
    expect(String(triggered[0]?.payload.message)).not.toContain("Fix it");
  });

  it("reads nothing for a pipeline that has not ended, and still logs it", async () => {
    const readMr = vi.fn(async () => null);
    const readMrPipelines = vi.fn(async () => []);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const status of ["created", "pending", "running", "canceled"]) {
        const result = await postHook(pipelineEvent(status), {
          readMr,
          readMrPipelines,
        });
        expect(result.triggered).toEqual([]);
        expect(log).toHaveBeenCalledWith(
          `relay: pipeline project=42 mr=!12 status=${status} ` +
            `wake=false reason=pipeline_${status}`,
        );
      }
    } finally {
      log.mockRestore();
    }
    expect(readMr).not.toHaveBeenCalled();
    expect(readMrPipelines).not.toHaveBeenCalled();
  });

  it("reads the pipeline list for a failure only", async () => {
    const readMrPipelines = vi.fn(async () => [{ status: "failed" }]);
    const deps = {
      ...pipelineDeps(["kit::task", "status::deploy-approved"], []),
      readMrPipelines,
    };

    const green = await postHook(pipelineEvent("success"), deps);
    expect(green.triggered).toHaveLength(1);
    expect(readMrPipelines).not.toHaveBeenCalled();

    const red = await postHook(pipelineEvent("failed"), deps);
    expect(red.triggered).toHaveLength(1);
    expect(readMrPipelines).toHaveBeenCalledTimes(1);
  });
});

describe("createRelayHandler — GitLab reads per wake", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** One handler over the real preflight and clone reads, and what they asked. */
  function countingHandler() {
    const reads: string[] = [];
    let repo = "g/p";
    vi.stubGlobal("fetch", async (url: string) => {
      const path = new URL(url).pathname.replace("/api/v4/projects/42", "");
      reads.push(path || "project");
      const body = path === ""
        ? { http_url_to_repo: `https://gitlab.example/${repo}.git` }
        : /^\/merge_requests\/\d+$/.test(path)
        ? {
          title: "t",
          labels: [],
          source_branch: "feature/x",
          target_branch: "main",
        }
        : [];
      return new Response(JSON.stringify(body), { status: 200 });
    });
    let now = 1_000_000;
    const mock = mockRuntimeClient();
    const handler = createRelayHandler(HOOK_ENV, {
      client: mock.client,
      fetchPreviousNoteAuthor: async () => null,
      recordSession: async () => {},
      ensureWebhook: async () => {},
      readMr: async () => null,
      labelSettleMs: 0,
      now: () => now,
    });
    const deliver = async (attributes: Record<string, unknown>) => {
      reads.length = 0;
      const { req, res, done } = mockReqRes(
        {
          object_kind: "merge_request",
          project: { id: 42, default_branch: "main" },
          object_attributes: attributes,
          changes: {
            labels: {
              previous: [{ title: "kit::task" }],
              current: attributes.labels,
            },
          },
        },
        "POST",
        "/hooks/gitlab",
        { "x-gitlab-token": "test-token" },
      );
      const handled = handler(req, res);
      await done;
      await handled;
      const { workdirClone, workdirRef } = mock.triggered.at(-1)!;
      return { workdirClone, workdirRef, reads: [...reads] };
    };
    return {
      mock,
      wake: (iid: number) =>
        deliver({
          action: "update",
          id: iid,
          iid,
          labels: [{ title: "kit::task" }, { title: "status::ready-for-review" }],
        }),
      split: (iid: number) =>
        deliver({
          action: "merge",
          id: iid,
          iid,
          labels: [{ title: "kit::spec" }],
        }),
      advance: (ms: number) => {
        now += ms;
      },
      rename: (path: string) => {
        repo = path;
      },
    };
  }

  const preflightReads = (iid: number) =>
    ["/resource_label_events", "", "/discussions", "/commits"]
      .map((suffix) => `/merge_requests/${iid}${suffix}`);

  it("reads the merge request once and the project once for many wakes", async () => {
    const relay = countingHandler();
    const clone = {
      workdirClone: "https://gitlab.example/g/p.git",
      workdirRef: "feature/x",
    };

    expect(await relay.wake(4)).toEqual({
      ...clone,
      reads: [...preflightReads(4), "project"],
    });
    expect(await relay.wake(5)).toEqual({ ...clone, reads: preflightReads(5) });
    expect(relay.mock.triggered).toHaveLength(2);
  });

  it("clones the target branch for a split, which has no preflight read", async () => {
    const relay = countingHandler();
    await relay.wake(4);

    expect(await relay.split(8)).toEqual({
      workdirClone: "https://gitlab.example/g/p.git",
      workdirRef: "main",
      reads: ["/merge_requests/8"],
    });
  });

  it("follows a renamed project once the cached clone URL expires", async () => {
    const relay = countingHandler();
    await relay.wake(4);
    relay.rename("g/renamed");
    relay.advance(5 * 60 * 1000 + 1);

    const after = await relay.wake(5);
    expect(after.reads).toContain("project");
    expect(after.workdirClone).toBe("https://gitlab.example/g/renamed.git");
  });
});


describe("createRelayHandler — a GitHub connection", () => {
  const ghEnv: NodeJS.ProcessEnv = {
    KIT_FORGE: "github",
    GITHUB_API_URL: "https://api.github.com",
    KIT_FORGE_WEB_URL: "https://github.com",
    GITHUB_REPOSITORY: "acme/app",
    GITLAB_TOKEN: "svc-token",
    KIT_TOKEN_DEVELOPER: "dev-token",
    KIT_IDENTITY_MODE: "machine-users",
    KIT_WEBHOOK_TOKEN: "gh-secret",
    RIG_RUNTIME_URL: "https://rig.example",
    RIG_RUNTIME_TOKEN: "rig-token",
  };
  const connection = {
    id: "acme-gh",
    tenantId: "acme",
    forge: "github" as const,
    apiUrl: "https://api.github.com",
    webUrl: "https://github.com",
    identityMode: "machine-users" as const,
    roles: { developer: { username: "acme-developer", tokenRef: "env://KIT_TOKEN_DEVELOPER" } },
  };
  const comment = {
    action: "created",
    comment: { id: 11, body: "@acme-developer please fix the test" },
    issue: {
      number: 7,
      id: 700,
      title: "Add thing",
      state: "open",
      labels: [{ name: "kit:task" }, { name: "status:ready" }],
      pull_request: { url: "x" },
    },
    repository: {
      id: 55,
      full_name: "acme/app",
      default_branch: "main",
      owner: { login: "acme" },
    },
    sender: { id: 3, login: "alice" },
  };

  type GitHubHarness = {
    handler: ReturnType<typeof createRelayHandler>;
    mock: ReturnType<typeof mockRuntimeClient>;
    ensured: Array<{ projectId: string; defaultBranch: string }>;
    lanes: Array<{ issueNumber: number; role: string; defaultBranch: string; actor?: string }>;
  };

  function gitHubHarness(extra: Partial<RelayDeps> = {}): GitHubHarness {
    const mock = mockRuntimeClient();
    const ensured: GitHubHarness["ensured"] = [];
    const lanes: GitHubHarness["lanes"] = [];
    const handler = createRelayHandler(ghEnv, {
      connection,
      client: mock.client,
      preflight: async (work) => ({ skip: false, message: work.message, priorSuccessAt: null }),
      resolveClone: async () => ({ cloneUrl: "https://github.com/acme/app.git", branch: "feature" }),
      fetchPreviousNoteAuthor: async () => null,
      recordSession: async () => {},
      ensureWebhook: async () => {},
      ensureLabels: async (opts) => {
        ensured.push(opts);
        return "ensured";
      },
      openIssueLane: async (opts) => {
        lanes.push(opts);
        return { action: "opened", number: 9, url: "https://github.com/acme/app/pull/9", kind: "task" };
      },
      labelSettleMs: 0,
      issuePipelines: false,
      ...extra,
    });
    return { handler, mock, ensured, lanes };
  }

  async function deliverGitHub(
    harness: GitHubHarness,
    body: unknown,
    event = "issue_comment",
    signatureSecret = "gh-secret",
  ) {
    const raw = JSON.stringify(body);
    const { createHmac } = await import("node:crypto");
    const signature = "sha256=" +
      createHmac("sha256", signatureSecret).update(raw).digest("hex");
    const { req, res, done } = mockReqRes(raw, "POST", "/hooks/github", {
      "x-github-event": event,
      "x-hub-signature-256": signature,
    });
    const pending = harness.handler(req, res);
    const result = await done;
    await pending;
    return result;
  }

  async function postGitHub(body: unknown, signatureSecret = "gh-secret") {
    const harness = gitHubHarness();
    const result = await deliverGitHub(harness, body, "issue_comment", signatureSecret);
    return { ...result, ...harness.mock, ensured: harness.ensured, lanes: harness.lanes };
  }

  const prPayload = (action: string, label: string, labels: string[]) => ({
    action,
    label: { name: label },
    pull_request: {
      number: 7,
      id: 700,
      title: "Add thing",
      state: "open",
      labels: labels.map((name) => ({ name })),
      html_url: "https://github.com/acme/app/pull/7",
      base: { ref: "main" },
      user: { id: 3, login: "alice" },
    },
    repository: comment.repository,
    sender: { id: 4, login: "acme-reviewer" },
  });

  it("wakes once for the two deliveries of one status change", async () => {
    // A status write is the old label off and the new one on: two deliveries
    // that both read the settled state.
    const settled = ["kit::task", "status::ready-for-review"];
    const harness = gitHubHarness({
      readMr: async () => ({ id: 700, labels: settled, state: "open" }),
    });
    await deliverGitHub(
      harness,
      prPayload("unlabeled", "status:in-progress", ["kit:task"]),
      "pull_request",
    );
    await deliverGitHub(
      harness,
      prPayload("labeled", "status:ready-for-review", ["kit:task", "status:ready-for-review"]),
      "pull_request",
    );
    expect(harness.mock.triggered.map((t) => t.sessionName)).toEqual([
      "agency-55-7-reviewer",
    ]);
  });

  it("does not wake the developer for the in-progress it set itself", async () => {
    const harness = gitHubHarness({
      readMr: async () => ({ id: 700, labels: ["kit::task", "status::in-progress"], state: "open" }),
    });
    await deliverGitHub(
      harness,
      {
        ...prPayload("labeled", "status:in-progress", ["kit:task", "status:in-progress"]),
        sender: { id: 5, login: "acme-developer" },
      },
      "pull_request",
    );
    expect(harness.mock.triggered).toHaveLength(0);
  });

  it("wakes the developer when a person sets in-progress", async () => {
    const harness = gitHubHarness({
      readMr: async () => ({ id: 700, labels: ["kit::task", "status::in-progress"], state: "open" }),
    });
    await deliverGitHub(
      harness,
      {
        ...prPayload("labeled", "status:in-progress", ["kit:task", "status:in-progress"]),
        sender: { id: 3, login: "alice" },
      },
      "pull_request",
    );
    expect(harness.mock.triggered.map((t) => t.sessionName)).toEqual([
      "agency-55-7-developer",
    ]);
  });

  it("closes the issue a merged task lane was opened for", async () => {
    const closed: Array<{ projectId: string; issueNumber: number; changeNumber: number }> = [];
    const harness = gitHubHarness({
      closeIssueLane: async (opts) => {
        closed.push(opts);
        return "closed";
      },
      readMr: async () => ({ id: 700, labels: ["kit::task"], state: "merged" }),
      writeMrLabels: async () => {},
    });
    const merged = (labels: string[], ref: string) => {
      const base = prPayload("closed", "", labels);
      return {
        ...base,
        pull_request: {
          ...base.pull_request,
          state: "closed",
          merged: true,
          merged_at: "2026-12-23T04:54:58Z",
          head: { ref },
        },
      };
    };
    await deliverGitHub(harness, merged(["kit:task", "status:deploy-approved"], "plan/issue-3"), "pull_request");
    expect(closed).toEqual([{ projectId: "55", issueNumber: 3, changeNumber: 7 }]);
    // A spec stays open for the tasks its split creates; other branches are not lanes.
    await deliverGitHub(harness, merged(["kit:spec"], "spec/issue-5"), "pull_request");
    await deliverGitHub(harness, merged(["kit:task"], "feature/thing"), "pull_request");
    expect(closed).toHaveLength(1);
  });

  it("wakes on the state the labels settled on, not the delivery's snapshot", async () => {
    const harness = gitHubHarness({
      readMr: async () => ({ id: 700, labels: ["kit::task", "status::approved"], state: "open" }),
    });
    await deliverGitHub(
      harness,
      prPayload("labeled", "status:ready-for-review", ["kit:task", "status:ready-for-review"]),
      "pull_request",
    );
    expect(harness.mock.triggered.map((t) => t.sessionName)).toEqual([
      "agency-55-7-tester",
    ]);
  });

  it("puts a plain pull request on the lane when a person summons the developer", async () => {
    const writes: Array<{ mrIid: number; labels: string[] }> = [];
    const harness = gitHubHarness({
      writeMrLabels: async (opts) => {
        writes.push({ mrIid: opts.mrIid, labels: opts.labels });
      },
      readMr: async () => ({ id: 700, labels: ["kit::task", "status::ready"], state: "open" }),
    });
    await deliverGitHub(harness, {
      ...comment,
      comment: { id: 13, body: "@acme-developer build this", author_association: "OWNER" },
      issue: { ...comment.issue, labels: [] },
    });
    expect(writes).toEqual([{ mrIid: 7, labels: ["kit::task", "status::ready"] }]);
    expect(harness.mock.triggered.map((t) => t.sessionName)).toEqual(["agency-55-7-developer"]);
    // The deliveries of that label write wake nobody a second time.
    await deliverGitHub(
      harness,
      prPayload("labeled", "status:ready", ["kit:task", "status:ready"]),
      "pull_request",
    );
    expect(harness.mock.triggered).toHaveLength(1);
  });

  it("wakes once for a pull request opened with labels and their deliveries", async () => {
    const labels = ["kit::spec", "status::draft"];
    const harness = gitHubHarness({
      readMr: async () => ({ id: 700, labels, state: "open" }),
    });
    const opened = {
      ...prPayload("opened", "", ["kit:spec", "status:draft"]),
      sender: { id: 9, login: "slopkit[bot]" },
    };
    await deliverGitHub(harness, opened, "pull_request");
    await deliverGitHub(
      harness,
      prPayload("labeled", "kit:spec", ["kit:spec", "status:draft"]),
      "pull_request",
    );
    await deliverGitHub(
      harness,
      prPayload("labeled", "status:draft", ["kit:spec", "status:draft"]),
      "pull_request",
    );
    expect(harness.mock.triggered.map((t) => t.sessionName)).toEqual([
      "agency-55-7-scaffolder",
    ]);
  });

  it("creates the labels of a repository it hears from", async () => {
    const { ensured } = await postGitHub(comment);
    expect(ensured).toEqual([{ projectId: "55", defaultBranch: "main" }]);
  });

  it("ignores a summon from someone without write access", async () => {
    const { triggered } = await postGitHub({
      ...comment,
      comment: { ...comment.comment, author_association: "NONE" },
    });
    expect(triggered).toHaveLength(0);
  });

  it("opens a lane change for a summon on an issue", async () => {
    const { status, triggered, lanes } = await postGitHub({
      ...comment,
      comment: { id: 12, body: "/agency developer", author_association: "OWNER" },
      issue: { number: 3, id: 300, title: "Fold accents", state: "open", labels: [] },
    });
    expect(status).toBe(204);
    expect(lanes).toEqual([
      { projectId: "55", issueNumber: 3, role: "developer", defaultBranch: "main", actor: "alice" },
    ]);
    // The change's own deliveries wake the developer, not the issue note.
    expect(triggered).toHaveLength(0);
  });

  it("does not open a lane for an issue summon from someone without write access", async () => {
    const { lanes } = await postGitHub({
      ...comment,
      comment: { id: 12, body: "/agency developer", author_association: "CONTRIBUTOR" },
      issue: { number: 3, id: 300, title: "Fold accents", state: "open", labels: [] },
    });
    expect(lanes).toHaveLength(0);
  });

  it("wakes the summoned role with a GitHub session env", async () => {
    const { status, triggered } = await postGitHub(comment);
    expect(status).toBe(204);
    expect(triggered.map((t) => t.sessionName)).toEqual(["agency-55-7-developer"]);
    expect(triggered[0]?.env).toMatchObject({
      KIT_FORGE: "github",
      GITHUB_TOKEN: "dev-token",
      GITLAB_TOKEN: "dev-token",
      GITLAB_HOST: "github.com",
      GITHUB_REPOSITORY: "acme/app",
      GITHUB_API_URL: "https://api.github.com",
    });
  });

  it("refuses a delivery whose signature does not match", async () => {
    const { status, triggered } = await postGitHub(comment, "wrong");
    expect(status).toBe(401);
    expect(triggered).toHaveLength(0);
  });

  it("serves GitHub deliveries at /hooks/github only", async () => {
    const handler = createRelayHandler(ghEnv, { connection });
    const { req, res, done } = mockReqRes({}, "POST", "/hooks/gitlab", {
      "x-gitlab-token": "gh-secret",
    });
    await handler(req, res);
    expect((await done).status).toBe(404);
  });
});


describe("createWebhookHandler — named stages across both forges", () => {
  const gitlabConnection: ForgeConnection = {
    id: "env",
    tenantId: "env",
    forge: "gitlab",
    apiUrl: "https://gitlab.example/api/v4",
    webUrl: "https://gitlab.example",
    identityMode: "single",
    shared: { username: "kit-relay", tokenRef: "env://GITLAB_TOKEN" },
  };
  const githubConnection: ForgeConnection = {
    id: "acme",
    tenantId: "acme",
    forge: "github",
    apiUrl: "https://api.github.com",
    webUrl: "https://github.com",
    identityMode: "single",
    shared: { username: "acme[bot]", tokenRef: "env://GITLAB_TOKEN", appId: "123" },
  };
  const GITLAB_ENV: NodeJS.ProcessEnv = {
    GITLAB_TOKEN: "gl-token",
    GITLAB_HOST: "gitlab.example",
    KIT_WEBHOOK_TOKEN: "gl-secret",
  };
  const GITHUB_ENV: NodeJS.ProcessEnv = {
    KIT_FORGE: "github",
    GITLAB_TOKEN: "gh-api-token",
    KIT_WEBHOOK_TOKEN: "gh-secret",
    KIT_FORGE_WEB_URL: "https://github.com",
  };
  const project = {
    id: 42,
    path_with_namespace: "group/project",
    default_branch: "main",
  };
  const noteEvent = {
    object_kind: "note",
    user: { username: "alice" },
    project,
    object_attributes: { id: 10, note: "hi" },
    merge_request: {
      id: 1001,
      iid: 3,
      labels: ["kit::task", "status::ready"],
    },
  };
  const pushEvent = {
    object_kind: "push",
    ref: "refs/heads/main",
    checkout_sha: "abc123",
    after: "abc123",
    project,
  };
  const issueEvent = {
    object_kind: "issue",
    user: { username: "alice" },
    project,
    object_attributes: { id: 5, iid: 5, action: "open" },
  };
  const subscription = {
    ownerSession: "agency-operator-chat1",
    conversationId: "chat1",
    projectId: "42",
    object: "pipeline" as const,
    createdAt: "2026-10-14T00:00:00Z",
  };
  const mrSubscription = { ...subscription, object: "mr" as const };
  const pipelineEvent = {
    object_kind: "pipeline",
    user: { username: "alice" },
    project,
    object_attributes: {
      id: 1234,
      pipeline_id: 1234,
      status: "failed",
      ref: "main",
      url: "https://gitlab.example/slopkit/g/pipelines/1234",
    },
  };
  const mrEvent = {
    object_kind: "merge_request",
    user: { username: "alice" },
    project,
    object_attributes: {
      action: "update",
      id: 1,
      iid: 12,
      title: "Lower timeout",
      labels: [{ title: "kit::task" }],
    },
  };
  const githubComment = {
    action: "created",
    comment: { id: 11, body: "hi" },
    issue: {
      number: 7,
      id: 700,
      title: "Add thing",
      state: "open",
      labels: [],
      pull_request: { url: "x" },
    },
    repository: {
      id: 55,
      full_name: "acme/app",
      default_branch: "main",
      owner: { login: "acme" },
    },
    sender: { id: 3, login: "alice" },
  };

  function wiring(
    env: NodeJS.ProcessEnv,
    connection: ForgeConnection,
    overrides: Partial<WebhookWiring> = {},
  ): WebhookWiring {
    return {
      env,
      connection,
      issuePipelines: true,
      ensureWebhookOnce: () => {},
      ensureLabelsOnce: () => {},
      syncPushFromRef: async () => {},
      runProjectPipeline: async () => new Response("{}", { status: 201 }),
      readSubscriptions: async () => [],
      promptOperator: async () => true,
      dispatchAgent: async () => null,
      ...overrides,
    };
  }

  async function call(
    handler: ReturnType<typeof createWebhookHandler>,
    body: unknown,
    opts: {
      url?: string;
      method?: string;
      headers?: Record<string, string>;
    } = {},
  ) {
    const { req, res, done } = mockReqRes(
      body,
      opts.method ?? "POST",
      opts.url ?? "/hooks/gitlab",
      opts.headers ?? {},
    );
    const claimed = await handler(
      req,
      res,
      new URL(opts.url ?? "/hooks/gitlab", "http://relay.local"),
    );
    if (!claimed) {
      return { claimed, status: 0, body: "", headers: {} as Record<string, string> };
    }
    const result = await done;
    return { claimed, ...result };
  }

  function refusedEvents() {
    return getRelayObservability().events(50).filter((e) =>
      e.kind === "webhook_refused"
    );
  }

  it("claims only the configured forge's POST hook path", async () => {
    const gl = createWebhookHandler(wiring(GITLAB_ENV, gitlabConnection));
    expect(
      await call(gl, noteEvent, {
        url: "/hooks/gitlab",
        headers: { "x-gitlab-token": "gl-secret" },
      }),
    ).toMatchObject({ claimed: true, status: 204 });
    expect(await call(gl, {}, { url: "/hooks/github" })).toMatchObject({
      claimed: false,
    });
    expect(
      await call(gl, {}, { url: "/hooks/gitlab", method: "GET" }),
    ).toMatchObject({ claimed: false });

    const gh = createWebhookHandler(wiring(GITHUB_ENV, githubConnection));
    expect(await call(gh, {}, { url: "/hooks/gitlab" })).toMatchObject({
      claimed: false,
    });
  });

  it("GitLab refuses a bad token before reading a byte of the body", async () => {
    let dataReads = 0;
    let endReads = 0;
    const req = {
      method: "POST",
      url: "/hooks/gitlab",
      headers: {
        "x-gitlab-token": "presented-token",
        "x-gitlab-event": "Merge Request Hook",
        "content-length": "2",
      },
      on(event: string, _cb: (arg?: Buffer) => void) {
        if (event === "data") dataReads += 1;
        if (event === "end") endReads += 1;
        return req;
      },
    } as unknown as IncomingMessage;
    const { res, done } = mockReqRes({}, "POST", "/hooks/gitlab");
    const ensureWebhookOnce = vi.fn();
    const ensureLabelsOnce = vi.fn();
    const syncPushFromRef = vi.fn(async () => {});
    const runProjectPipeline = vi.fn(async () => new Response("{}"));
    const dispatchAgent = vi.fn(async () => null);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, {
        ensureWebhookOnce,
        ensureLabelsOnce,
        syncPushFromRef,
        runProjectPipeline,
        dispatchAgent,
      }),
    );
    const claimed = await handler(req, res, new URL("/hooks/gitlab", "http://relay.local"));
    const result = await done;
    expect(claimed).toBe(true);
    expect(result).toMatchObject({ status: 401, body: "unauthorized" });
    expect(result.headers["Content-Type"]).toBe("text/plain");
    expect(dataReads).toBe(0);
    expect(endReads).toBe(0);
    expect(ensureWebhookOnce).not.toHaveBeenCalled();
    expect(ensureLabelsOnce).not.toHaveBeenCalled();
    expect(syncPushFromRef).not.toHaveBeenCalled();
    expect(runProjectPipeline).not.toHaveBeenCalled();
    expect(dispatchAgent).not.toHaveBeenCalled();
    expect(refusedEvents()).toEqual([
      expect.objectContaining({
        detail: expect.stringContaining(
          "401 bad or missing x-gitlab-token (Merge Request Hook, 2 bytes)",
        ),
      }),
    ]);
    const logged = errSpy.mock.calls.flat().join(" ");
    expect(logged).not.toContain("presented-token");
    expect(JSON.stringify(refusedEvents())).not.toContain("presented-token");
    errSpy.mockRestore();
  });

  it("GitHub refuses a bad or missing signature before parse or dispatch", async () => {
    for (
      const [env, signature] of [
        [GITHUB_ENV, "sha256=deadbeef"],
        [{ ...GITHUB_ENV, KIT_WEBHOOK_TOKEN: "" }, ""],
      ] as Array<[NodeJS.ProcessEnv, string]>
    ) {
      setRelayObservability(createRelayObservability({ persisted: null }));
      const dispatchAgent = vi.fn(async () => null);
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const handler = createWebhookHandler(
        wiring(env, githubConnection, { dispatchAgent }),
      );
      const result = await call(handler, "not json", {
        url: "/hooks/github",
        headers: {
          "x-github-event": "issue_comment",
          ...(signature ? { "x-hub-signature-256": signature } : {}),
        },
      });
      expect(result).toMatchObject({ claimed: true, status: 401, body: "unauthorized" });
      expect(result.headers["Content-Type"]).toBe("text/plain");
      expect(dispatchAgent).not.toHaveBeenCalled();
      const events = refusedEvents();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        detail: expect.stringContaining(
          signature
            ? "401 bad or missing x-hub-signature-256"
            : "401 KIT_WEBHOOK_TOKEN unset",
        ),
      });
      const serialised = JSON.stringify(events) + errSpy.mock.calls.flat().join(" ");
      expect(serialised).not.toContain("deadbeef");
      expect(serialised).not.toContain("gh-secret");
      errSpy.mockRestore();
    }
  });

  it("push acks before sync, returns without dispatch, and a failed sync keeps one 204", async () => {
    let ackedBeforeSync = false;
    let resRef: ServerResponse | undefined;
    const syncPushFromRef = vi.fn(async () => {
      ackedBeforeSync = Boolean(resRef?.headersSent);
    });
    const dispatchAgent = vi.fn(async () => null);
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, { syncPushFromRef, dispatchAgent }),
    );
    const { req, res, done } = mockReqRes(
      pushEvent,
      "POST",
      "/hooks/gitlab",
      { "x-gitlab-token": "gl-secret" },
    );
    resRef = res;
    await handler(req, res, new URL("/hooks/gitlab", "http://relay.local"));
    const result = await done;
    expect(result).toMatchObject({ status: 204, body: "" });
    expect(ackedBeforeSync).toBe(true);
    expect(syncPushFromRef).toHaveBeenCalledTimes(1);
    expect(dispatchAgent).not.toHaveBeenCalled();

    const failing = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, {
        syncPushFromRef: async () => {
          throw new Error("update MR failed");
        },
      }),
    );
    const failed = await call(failing, pushEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(failed).toMatchObject({ status: 204, body: "" });
    expect(refusedEvents()).toEqual([]);
  });

  it("ignored push acks and returns before sync or dispatch", async () => {
    const syncPushFromRef = vi.fn(async () => {});
    const dispatchAgent = vi.fn(async () => null);
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, { syncPushFromRef, dispatchAgent }),
    );
    const result = await call(
      handler,
      { object_kind: "push", ref: "refs/heads/feat/x", project },
      { headers: { "x-gitlab-token": "gl-secret" } },
    );
    expect(result).toMatchObject({ status: 204, body: "" });
    expect(syncPushFromRef).not.toHaveBeenCalled();
    expect(dispatchAgent).not.toHaveBeenCalled();
  });

  it("pipeline prompts subscriptions and still reaches the agent wake with one 204", async () => {
    const promptOperator = vi.fn(async () => true);
    const dispatchAgent = vi.fn(async () => ({ dispatched: 1 }));
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, {
        readSubscriptions: async () => [subscription],
        promptOperator,
        dispatchAgent,
      }),
    );
    const result = await call(handler, pipelineEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result).toMatchObject({ status: 204, body: "" });
    expect(promptOperator).toHaveBeenCalledTimes(1);
    expect(dispatchAgent).toHaveBeenCalledTimes(1);
  });

  it("subscribed merge request prompts and dispatches with the prompt line and one 204", async () => {
    const promptOperator = vi.fn(async () => true);
    const dispatchAgent = vi.fn<WebhookWiring["dispatchAgent"]>(
      async () => ({ dispatched: 0 }),
    );
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, {
        readSubscriptions: async () => [mrSubscription],
        promptOperator,
        dispatchAgent,
      }),
    );
    const result = await call(handler, mrEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result).toMatchObject({ status: 204, body: "" });
    expect(promptOperator).toHaveBeenCalledTimes(1);
    expect(dispatchAgent).toHaveBeenCalledTimes(1);
    expect(
      String(dispatchAgent.mock.calls[0]?.[0]?.subscriptionLine),
    ).toContain("Subscribed event:");
  });

  it("failures after an ack write no second response", async () => {
    const dispatchAgent = vi.fn(async () => {
      throw new Error("dispatch exploded");
    });
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, {
        readSubscriptions: async () => {
          throw new Error("store unreachable");
        },
        dispatchAgent,
      }),
    );
    const result = await call(handler, mrEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result).toMatchObject({ status: 204, body: "" });
    expect(dispatchAgent).toHaveBeenCalledTimes(1);
    expect(refusedEvents()).toEqual([]);
  });

  it("issue sync replies with the upstream status and JSON body unchanged", async () => {
    const runProjectPipeline = vi.fn(async () =>
      new Response('{"id":1}', {
        status: 201,
        headers: { "content-type": "application/json" },
      })
    );
    const dispatchAgent = vi.fn(async () => null);
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, { runProjectPipeline, dispatchAgent }),
    );
    const result = await call(handler, issueEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result).toMatchObject({ status: 201, body: '{"id":1}' });
    expect(result.headers["Content-Type"]).toBe("application/json");
    expect(runProjectPipeline).toHaveBeenCalledTimes(1);
    expect(dispatchAgent).not.toHaveBeenCalled();
  });

  it("stored-connection issue event acks with no pipeline", async () => {
    const runProjectPipeline = vi.fn(async () => new Response("{}"));
    const dispatchAgent = vi.fn(async () => null);
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, {
        issuePipelines: false,
        runProjectPipeline,
        dispatchAgent,
      }),
    );
    const result = await call(handler, issueEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result).toMatchObject({ status: 204, body: "" });
    expect(runProjectPipeline).not.toHaveBeenCalled();
    expect(dispatchAgent).not.toHaveBeenCalled();
  });

  it("GitHub App skips ensureHook while a hook connection ensures it", async () => {
    const body = JSON.stringify(githubComment);
    const signature = "sha256=" +
      createHmac("sha256", "gh-secret").update(body).digest("hex");
    const ensureWebhookOnce = vi.fn();
    const dispatchAgent = vi.fn(async () => null);
    const handler = createWebhookHandler(
      wiring(GITHUB_ENV, githubConnection, { ensureWebhookOnce, dispatchAgent }),
    );
    const result = await call(handler, body, {
      url: "/hooks/github",
      headers: {
        "x-github-event": "issue_comment",
        "x-hub-signature-256": signature,
      },
    });
    expect(result).toMatchObject({ claimed: true, status: 204 });
    expect(ensureWebhookOnce).not.toHaveBeenCalled();
    expect(dispatchAgent).toHaveBeenCalledTimes(1);
  });

  it("connection-shaped deliveries select forge and tokens from the handed deps", async () => {
    const dispatchAgent = vi.fn(async () => null);
    const gitlab = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, { dispatchAgent }),
    );
    const gl = await call(gitlab, noteEvent, {
      url: "/hooks/gitlab",
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(gl).toMatchObject({ claimed: true, status: 204 });
    expect(dispatchAgent).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "42",
      apiToken: "gl-token",
    }));

    dispatchAgent.mockClear();
    const body = JSON.stringify(githubComment);
    const signature = "sha256=" +
      createHmac("sha256", "gh-secret").update(body).digest("hex");
    const github = createWebhookHandler(
      wiring(GITHUB_ENV, githubConnection, { dispatchAgent }),
    );
    expect(
      await call(github, body, {
        url: "/hooks/gitlab",
        headers: { "x-hub-signature-256": signature },
      }),
    ).toMatchObject({ claimed: false });
    const gh = await call(github, body, {
      url: "/hooks/github",
      headers: {
        "x-github-event": "issue_comment",
        "x-hub-signature-256": signature,
      },
    });
    expect(gh).toMatchObject({ claimed: true, status: 204 });
    expect(dispatchAgent).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "55",
      apiToken: "gh-api-token",
    }));
  });

  it("answers 500 when the payload names no project and records the refusal", async () => {
    const handler = createWebhookHandler(wiring(GITLAB_ENV, gitlabConnection));
    const result = await call(
      handler,
      { object_kind: "merge_request", object_attributes: { iid: 7 } },
      {
        headers: {
          "x-gitlab-token": "gl-secret",
          "x-gitlab-event": "Merge Request Hook",
        },
      },
    );
    expect(result).toMatchObject({
      status: 500,
      body: "project id missing from webhook",
    });
    expect(refusedEvents()).toEqual([
      expect.objectContaining({
        mrIid: 7,
        detail: expect.stringContaining(
          "500 project id missing object_kind=merge_request",
        ),
      }),
    ]);
  });

  it("answers 500 when a sync pipeline has no token", async () => {
    const dispatchAgent = vi.fn(async () => null);
    const handler = createWebhookHandler(
      wiring(
        { KIT_WEBHOOK_TOKEN: "gl-secret", GITLAB_HOST: "gitlab.example" },
        gitlabConnection,
        { dispatchAgent },
      ),
    );
    const result = await call(handler, issueEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result).toMatchObject({ status: 500, body: "GITLAB_TOKEN required" });
    expect(dispatchAgent).not.toHaveBeenCalled();
  });

  it("answers 400 on a parse failure and records the refusal", async () => {
    const handler = createWebhookHandler(wiring(GITLAB_ENV, gitlabConnection));
    const result = await call(handler, "not json", {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result.status).toBe(400);
    expect(refusedEvents()).toEqual([
      expect.objectContaining({
        detail: expect.stringContaining("400"),
        reason: expect.stringContaining("not valid JSON"),
      }),
    ]);
  });

  it("answers 400 on an oversized body and records the refusal", async () => {
    const handler = createWebhookHandler(wiring(GITLAB_ENV, gitlabConnection));
    const { req, res, done } = mockReqRes("{}", "POST", "/hooks/gitlab", {
      "x-gitlab-token": "gl-secret",
      "x-gitlab-event": "Merge Request Hook",
      "content-length": String(5 * 1024 * 1024),
    });
    await handler(req, res, new URL("/hooks/gitlab", "http://relay.local"));
    const result = await done;
    expect(result.status).toBe(400);
    expect(refusedEvents()).toEqual([
      expect.objectContaining({
        detail: expect.stringContaining("400 body too large"),
      }),
    ]);
  });

  it("answers 400 on an unexpected error when nothing has been sent yet", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = createWebhookHandler(
      wiring(GITLAB_ENV, gitlabConnection, {
        runProjectPipeline: async () => {
          throw new Error("pipeline down");
        },
      }),
    );
    const result = await call(handler, issueEvent, {
      headers: { "x-gitlab-token": "gl-secret" },
    });
    expect(result).toMatchObject({ status: 400, body: "pipeline down" });
    expect(refusedEvents()).toEqual([
      expect.objectContaining({
        detail: expect.stringContaining("400 pipeline down"),
        reason: "pipeline down",
      }),
    ]);
    expect(errSpy.mock.calls.flat().join(" ")).toContain("handler error");
    errSpy.mockRestore();
  });
});
