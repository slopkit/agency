import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { REDRIVE_PATH } from "../../src/integration/stall-redrive.ts";
import { createHostedClosedHandler } from "./hosted-closed.ts";

function call(
  handler: ReturnType<typeof createHostedClosedHandler>,
  url: string,
  method = "GET",
) {
  let status = 0;
  let headers: Record<string, string> = {};
  let body = "";
  const req = { method, url, headers: {} } as unknown as IncomingMessage;
  const res = {
    headersSent: false,
    writeHead(code: number, h?: Record<string, string>) {
      status = code;
      headers = h ?? {};
      return res;
    },
    end(chunk?: string) {
      body = chunk ?? "";
      return res;
    },
  } as unknown as ServerResponse;
  return handler(req, res, new URL(url, "http://relay.local"))
    .then((claimed) => ({ claimed, status, headers, body }));
}

describe("createHostedClosedHandler", () => {
  it("closes the env tenant's hooks and the cross-tenant routes with 404 not found and no Content-Type", async () => {
    const handler = createHostedClosedHandler();
    const paths: Array<[string, string]> = [
      ["/hooks/github", "POST"],
      ["/hooks/gitlab", "POST"],
      ["/debug", "GET"],
      ["/api/state", "GET"],
      ["/api/events", "GET"],
      [REDRIVE_PATH, "POST"],
      ["/api/operator/env", "GET"],
    ];
    for (const [path, method] of paths) {
      const res = await call(handler, path, method);
      expect(res, path).toEqual({
        claimed: true,
        status: 404,
        headers: {},
        body: "not found",
      });
    }
  });

  it("closes the trailing-slash forms and the whole operator prefix", async () => {
    const handler = createHostedClosedHandler();
    expect((await call(handler, "/debug/")).status).toBe(404);
    expect((await call(handler, "/api/operator")).status).toBe(404);
    expect((await call(handler, "/api/operator/anything/else", "POST")).status).toBe(404);
  });

  it("claims no other path and writes nothing for it", async () => {
    const handler = createHostedClosedHandler();
    for (const path of ["/health", "/hooks/github/app", "/hooks/gitlab/acme", "/api/hosted/me", "/"]) {
      expect(await call(handler, path), path).toEqual({
        claimed: false,
        status: 0,
        headers: {},
        body: "",
      });
    }
  });
});
