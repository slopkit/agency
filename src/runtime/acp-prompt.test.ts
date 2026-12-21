import { describe, expect, it } from "vitest";
import {
  acpPrompt,
  acpUrl,
  AcpRpcError,
  isUnknownSessionError,
  type AcpSocket,
  type AcpSocketFactory,
} from "./acp-prompt.ts";

type Listener = (event: never) => void;

/**
 * A scripted `/v1/acp` peer: `answer` gets each request the client sends and
 * returns the frames the runtime would send back.
 */
function fakeRuntime(
  answer: (request: { id?: number; method?: string; params?: unknown }) => unknown[],
) {
  const sent: Array<{ id?: number; method?: string; params?: unknown; error?: unknown }> = [];
  const opened: Array<{ url: string; headers: Record<string, string> }> = [];
  let closed = false;
  const factory: AcpSocketFactory = (url, init) => {
    opened.push({ url, headers: init.headers });
    const listeners = new Map<string, Listener[]>();
    const emit = (type: string, event: unknown) => {
      for (const listener of listeners.get(type) ?? []) {
        (listener as (event: unknown) => void)(event);
      }
    };
    const socket: AcpSocket = {
      send(data) {
        const message = JSON.parse(data) as {
          id?: number;
          method?: string;
          params?: unknown;
        };
        sent.push(message);
        queueMicrotask(() => {
          for (const frame of answer(message)) {
            emit("message", { data: JSON.stringify(frame) });
          }
        });
      },
      close() {
        closed = true;
      },
      addEventListener(type: string, listener: Listener) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
    } as AcpSocket;
    queueMicrotask(() => emit("open", {}));
    return socket;
  };
  return { factory, sent, opened, isClosed: () => closed };
}

const chunk = (text: string) => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId: "s1",
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  },
});

describe("acpPrompt", () => {
  it("initializes, prompts once and joins the streamed agent text", async () => {
    const runtime = fakeRuntime((request) => {
      if (request.method === "initialize") {
        return [{ jsonrpc: "2.0", id: request.id, result: { protocolVersion: 1 } }];
      }
      if (request.method === "session/prompt") {
        return [
          chunk("hel"),
          chunk("lo"),
          { jsonrpc: "2.0", id: request.id, result: { stopReason: "end_turn" } },
        ];
      }
      return [];
    });
    const result = await acpPrompt({
      baseUrl: "https://rig.example/",
      token: "jwt",
      sessionId: "s1",
      prompt: "wake",
      socket: runtime.factory,
    });
    expect(result).toEqual({ stopReason: "end_turn", text: "hello" });
    expect(runtime.opened).toEqual([
      { url: "wss://rig.example/v1/acp", headers: { authorization: "Bearer jwt" } },
    ]);
    expect(runtime.sent.map((m) => m.method)).toEqual(["initialize", "session/prompt"]);
    expect(runtime.sent[1]?.params).toEqual({
      sessionId: "s1",
      prompt: [{ type: "text", text: "wake" }],
    });
    expect(runtime.isClosed()).toBe(true);
  });

  it("rejects with the runtime's JSON-RPC error", async () => {
    const runtime = fakeRuntime((request) =>
      request.method === "initialize"
        ? [{ jsonrpc: "2.0", id: request.id, result: {} }]
        : [{
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32602, message: "unknown session s1" },
        }]
    );
    const error = await acpPrompt({
      baseUrl: "https://rig.example",
      token: "jwt",
      sessionId: "s1",
      prompt: "wake",
      socket: runtime.factory,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AcpRpcError);
    expect(isUnknownSessionError(error)).toBe(true);
    expect(isUnknownSessionError(new Error("unknown session s1"))).toBe(false);
  });

  it("refuses a request from the agent instead of leaving the turn waiting", async () => {
    const runtime = fakeRuntime((request) => {
      if (request.method === "initialize") {
        return [{ jsonrpc: "2.0", id: request.id, result: {} }];
      }
      if (request.method === "session/prompt") {
        return [{ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: {} }];
      }
      return [{ jsonrpc: "2.0", id: 2, result: { stopReason: "refusal" } }];
    });
    const result = await acpPrompt({
      baseUrl: "http://127.0.0.1:7443",
      token: "jwt",
      sessionId: "s1",
      prompt: "wake",
      socket: runtime.factory,
    });
    expect(result.stopReason).toBe("refusal");
    expect(runtime.sent[2]).toMatchObject({ id: 99, error: { code: -32601 } });
  });

  it("maps http to ws and https to wss", () => {
    expect(acpUrl("http://127.0.0.1:7443")).toBe("ws://127.0.0.1:7443/v1/acp");
    expect(acpUrl("https://rig-runtime.slopkit.dev/")).toBe(
      "wss://rig-runtime.slopkit.dev/v1/acp",
    );
  });
});
