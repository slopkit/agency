import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createRelayHandler } from "../server.ts";
import { mockReqRes, resetRelayState } from "../test-support.ts";

afterEach(resetRelayState);

describe("createRelayHandler — events route", () => {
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
