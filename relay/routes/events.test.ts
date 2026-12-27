import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createRelayHandler } from "../server.ts";
import type { RelayEventLog } from "../event-log.ts";
import {
  createRelayObservability,
  getRelayObservability,
  setRelayObservability,
  type RelayEvent,
} from "../observability.ts";
import { mockReqRes, resetRelayState } from "../test-support.ts";

afterEach(resetRelayState);

describe("createRelayHandler — events route", () => {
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

  it("keeps the bare JSON content type on both its answers", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/", KIT_WEBHOOK_TOKEN: "tok" },
      { eventLog: null },
    );
    const denied = await call(handler, "", "/api/events");
    expect(denied.status).toBe(401);
    expect(denied.headers).toEqual({ "Content-Type": "application/json" });
    const ok = await call(handler, "", "/api/events", {
      "x-gitlab-token": "tok",
    });
    expect(ok.status).toBe(200);
    expect(ok.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("reads the connection env's own webhook token", async () => {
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
        KIT_WEBHOOK_TOKEN: "acme-hook",
      },
      { connection, eventLog: null, transcripts: null },
    );
    const denied = await call(handler, "", "/api/events", {
      "x-gitlab-token": "wrong",
    });
    expect(denied.status).toBe(401);
    const ok = await call(handler, "", "/api/events", {
      "x-gitlab-token": "acme-hook",
    });
    expect(ok.status).toBe(200);
  });
});

async function call(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  body: string,
  url: string,
  headers: Record<string, string> = {},
) {
  const { req, res, done } = mockReqRes(body, "GET", url, headers);
  const pending = handler(req, res);
  const result = await done;
  await pending;
  return result;
}
