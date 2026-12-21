import { describe, expect, it } from "vitest";
import { callMemoryTool } from "./mcp-call.ts";
import { operatorMemoryAsk, operatorMemoryCall } from "./operator-layer.ts";

type Seen = { url: string; headers: Headers; body: Record<string, unknown> };

function fakeFetch(reply: unknown, status = 200, seen: Seen[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return new Response(typeof reply === "string" ? reply : JSON.stringify(reply), { status });
  }) as typeof fetch;
}

const ok = (text: string) => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }], isError: false } });

const layerEnv = {
  KIT_MEMORY_BACKEND: "layer",
  MEM_MCP_URL: "http://127.0.0.1:41000/mcp",
  MEM_ASK_MCP_URL: "http://127.0.0.1:41001/mcp",
  MEM_ASK_TOKEN: "jwt",
  RIG_SESSION_ID: "sess-1",
} as NodeJS.ProcessEnv;

describe("callMemoryTool", () => {
  it("posts one tools/call with the caller headers and returns the text", async () => {
    const seen: Seen[] = [];
    const out = await callMemoryTool("http://m/mcp", "grep", { scope: "both", pattern: "x" }, {
      caller: { harness: "opencode", session: "s", role: "operator" },
      fetchImpl: fakeFetch(ok("shared/a.md:1:x\n"), 200, seen),
    });
    expect(out).toEqual({ text: "shared/a.md:1:x\n", error: "" });
    expect(seen[0]?.body).toMatchObject({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "grep", arguments: { scope: "both", pattern: "x" } },
    });
    expect(seen[0]?.headers.get("x-mem-role")).toBe("operator");
    expect(seen[0]?.headers.get("x-mem-harness")).toBe("opencode");
    expect(seen[0]?.headers.get("x-mem-session")).toBe("s");
  });

  it("reports a tool error, a JSON-RPC error, an HTTP error and a dead service", async () => {
    const toolError = await callMemoryTool("http://m/mcp", "read", {}, {
      fetchImpl: fakeFetch({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "no such page" }], isError: true } }),
    });
    expect(toolError).toEqual({ text: "", error: "no such page" });
    const rpc = await callMemoryTool("http://m/mcp", "nope", {}, {
      fetchImpl: fakeFetch({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: 'unknown tool "nope"' } }),
    });
    expect(rpc.error).toContain('unknown tool "nope"');
    const http = await callMemoryTool("http://m/mcp", "read", {}, { fetchImpl: fakeFetch("down", 503) });
    expect(http.error).toContain("HTTP 503");
    const dead = await callMemoryTool("http://m/mcp", "read", {}, {
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    });
    expect(dead.error).toContain("ECONNREFUSED");
  });
});

describe("operatorMemoryCall", () => {
  it("is null off the layer, so the adapter keeps the built-in path", async () => {
    expect(await operatorMemoryCall("read", { scope: "shared" }, { env: {} as NodeJS.ProcessEnv })).toBeNull();
    // On the layer backend without the service's URL: still built-in.
    expect(
      await operatorMemoryCall("read", { scope: "shared" }, { env: { KIT_MEMORY_BACKEND: "layer" } as NodeJS.ProcessEnv }),
    ).toBeNull();
  });

  it("calls the mem service as the operator on the layer", async () => {
    const seen: Seen[] = [];
    const out = await operatorMemoryCall("write", { scope: "role", path: "a.md", content: "x" }, {
      env: layerEnv,
      fetchImpl: fakeFetch(ok("wrote roles/operator/a.md\n"), 200, seen),
    });
    expect(out).toBe("wrote roles/operator/a.md\n");
    expect(seen[0]?.url).toBe("http://127.0.0.1:41000/mcp");
    expect(seen[0]?.headers.get("x-mem-session")).toBe("sess-1");
  });

  it("prefixes a failure with error:", async () => {
    const out = await operatorMemoryCall("read", { scope: "shared" }, {
      env: layerEnv,
      fetchImpl: fakeFetch("down", 502),
    });
    expect(out).toMatch(/^error: .*HTTP 502/);
  });
});

describe("operatorMemoryAsk", () => {
  it("asks the ask service", async () => {
    const seen: Seen[] = [];
    const out = await operatorMemoryAsk("why?", { env: layerEnv, fetchImpl: fakeFetch(ok("Because."), 200, seen) });
    expect(out).toBe("Because.");
    expect(seen[0]?.url).toBe("http://127.0.0.1:41001/mcp");
    expect(seen[0]?.body).toMatchObject({ params: { name: "ask", arguments: { question: "why?" } } });
  });

  it("says why it cannot ask without a token", async () => {
    const env = { ...layerEnv, MEM_ASK_TOKEN: "" } as NodeJS.ProcessEnv;
    const out = await operatorMemoryAsk("why?", { env, fetchImpl: fakeFetch(ok("x")) });
    expect(out).toMatch(/^error: ask is not available/);
  });
});
