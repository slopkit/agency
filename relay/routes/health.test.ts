import { afterEach, describe, expect, it } from "vitest";
import { createRelayHandler } from "../server.ts";
import { mockReqRes, resetRelayState } from "../test-support.ts";

afterEach(resetRelayState);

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

  it("answers with only the plain text content type", async () => {
    const handler = createRelayHandler({ RELAY_GIT_COMMIT: "abc" }, {});
    const { req, res, done } = mockReqRes("", "GET", "/health");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.headers).toEqual({ "Content-Type": "text/plain" });
  });
});
