import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { ackOnce, sendBody, sendHtml, sendJson, sendText } from "./reply.ts";

function fakeRes(headersSent = false) {
  const state = {
    status: 0,
    headers: {} as Record<string, string>,
    body: "",
    writes: 0,
    ended: false,
  };
  const res = {
    headersSent,
    writeHead(status: number, headerMap?: Record<string, string>) {
      if (res.headersSent) throw new Error("headers already sent");
      state.status = status;
      state.headers = { ...headerMap };
      state.writes += 1;
      return res;
    },
    end(chunk?: string) {
      state.body = chunk ?? "";
      state.ended = true;
      res.headersSent = true;
      return res;
    },
  } as unknown as ServerResponse & { headersSent: boolean };
  return { res, state };
}

describe("relay reply helpers", () => {
  it("sends JSON with only the JSON content type by default", () => {
    const { res, state } = fakeRes();
    sendJson(res, 200, { ok: true });
    expect(state.status).toBe(200);
    expect(state.headers).toEqual({ "Content-Type": "application/json" });
    expect(state.body).toBe('{"ok":true}');
  });

  it("adds the caller's headers without changing the JSON content type", () => {
    const { res, state } = fakeRes();
    sendJson(res, 401, { error: "no" }, {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    expect(state.headers).toEqual({
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
  });

  it("sends text with text/plain by default and the caller's headers", () => {
    const plain = fakeRes();
    sendText(plain.res, 200, "ok\n");
    expect(plain.state.headers).toEqual({ "Content-Type": "text/plain" });
    expect(plain.state.body).toBe("ok\n");

    const withHeaders = fakeRes();
    sendText(withHeaders.res, 401, "unauthorized", {
      "Cache-Control": "no-store",
    });
    expect(withHeaders.state.headers).toEqual({
      "Content-Type": "text/plain",
      "Cache-Control": "no-store",
    });
  });

  it("sends a body with exactly the headers named and no default type", () => {
    const { res, state } = fakeRes();
    sendBody(res, 404, "not found");
    expect(state.status).toBe(404);
    expect(state.headers).toEqual({});
    expect(state.body).toBe("not found");
  });

  it("sends HTML with its content type and any caller headers", () => {
    const { res, state } = fakeRes();
    sendHtml(res, 200, "<p>hi</p>", {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    expect(state.headers).toEqual({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    expect(state.body).toBe("<p>hi</p>");
  });

  it("acks with 204 when nothing has answered yet", () => {
    const { res, state } = fakeRes();
    ackOnce(res);
    expect(state.status).toBe(204);
    expect(state.headers).toEqual({});
    expect(state.body).toBe("");
    expect(state.writes).toBe(1);
    expect(state.ended).toBe(true);
  });

  it("writes nothing when the response has already started", () => {
    const { res, state } = fakeRes(true);
    expect(() => ackOnce(res)).not.toThrow();
    expect(state.writes).toBe(0);
    expect(state.ended).toBe(false);
  });
});
