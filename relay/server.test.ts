import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  createProjectPipeline,
  createRelayHandler,
  fetchPreviousNoteAuthor,
} from "./server.ts";
import { defaultRecordSession } from "./env-deps.ts";
import { mockReqRes, resetRelayState } from "./test-support.ts";

afterEach(resetRelayState);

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

describe("createRelayHandler — route order", () => {
  async function request(
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
    method: string,
    url: string,
    headers: Record<string, string> = {},
  ) {
    const { req, res, done } = mockReqRes("", method, url, headers);
    const pending = handler(req, res);
    const result = await done;
    await pending;
    return result;
  }

  it("answers health, events and re-drive without consulting the console", async () => {
    const calls: string[] = [];
    const handler = createRelayHandler(
      { KIT_WEBHOOK_TOKEN: "tok", RIG_RUNTIME_URL: "https://rig.example" },
      {
        consoleHandler: async (_req, res, url) => {
          calls.push(url.pathname);
          res.writeHead(418).end("console");
          return true;
        },
      },
    );
    expect((await request(handler, "GET", "/health")).status).toBe(200);
    expect(
      (await request(handler, "GET", "/api/events", {
        "x-gitlab-token": "tok",
      })).status,
    ).toBe(200);
    expect((await request(handler, "POST", "/api/redrive")).status).toBe(401);
    expect(calls).toEqual([]);
    const consoleAnswer = await request(handler, "GET", "/anything");
    expect(consoleAnswer.status).toBe(418);
    expect(calls).toEqual(["/anything"]);
  });

  it("asks the console before the operator prefix and the webhook", async () => {
    const calls: string[] = [];
    const handler = createRelayHandler(
      {
        KIT_WEBHOOK_TOKEN: "tok",
        RIG_RUNTIME_TOKEN: "rig-token",
        RIG_RUNTIME_URL: "https://rig.example",
      },
      {
        consoleHandler: async (_req, _res, url) => {
          calls.push(url.pathname);
          return false;
        },
      },
    );
    const operator = await request(handler, "GET", "/api/operator/env", {
      authorization: "Bearer rig-token",
    });
    expect(operator.status).toBe(200);
    const hook = await request(handler, "POST", "/hooks/gitlab", {
      "x-gitlab-token": "bad",
    });
    expect(hook.status).toBe(401);
    expect(calls).toEqual(["/api/operator/env", "/hooks/gitlab"]);
  });

  it("matches the configured hook path before the unknown-route 404", async () => {
    const handler = createRelayHandler(
      { KIT_WEBHOOK_TOKEN: "tok" },
      { transcripts: null },
    );
    const refused = await request(handler, "POST", "/hooks/gitlab", {
      "x-gitlab-token": "bad",
    });
    expect(refused.status).toBe(401);
    expect(refused.body).toBe("unauthorized");
    expect(refused.headers).toEqual({ "Content-Type": "text/plain" });
    expect(
      (await request(handler, "POST", "/hooks/github")).status,
    ).toBe(404);
    expect((await request(handler, "GET", "/hooks/gitlab")).status).toBe(404);
  });

  it("answers the unknown-route 404 with no content type", async () => {
    const handler = createRelayHandler(
      { KIT_WEBHOOK_TOKEN: "tok" },
      { transcripts: null },
    );
    const result = await request(handler, "GET", "/nobody/claims/this");
    expect(result.status).toBe(404);
    expect(result.body).toBe("not found");
    expect(result.headers).toEqual({});
  });
});
