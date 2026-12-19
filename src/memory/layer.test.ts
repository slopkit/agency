import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchMemoryStartup,
  memoryFetch,
  memoryHeaders,
  memoryTurn,
  setMemoryTurn,
  type MemoryClient,
} from "./layer.ts";

const caller = { session: "s-abc", role: "developer" };
const layer = {
  url: "http://127.0.0.1:41234/mcp",
  tools: ["read"],
  system: "flat-wiki" as const,
  askUrl: null,
};

beforeEach(() => setMemoryTurn(0));

describe("memoryHeaders", () => {
  it("names the harness, session and role, and the turn once there is one", () => {
    expect(memoryHeaders(caller)).toEqual({
      "x-mem-harness": "flue",
      "x-mem-session": "s-abc",
      "x-mem-role": "developer",
    });
    setMemoryTurn(3);
    expect(memoryTurn()).toBe(3);
    expect(memoryHeaders(caller)["x-mem-turn"]).toBe("3");
  });
});

describe("memoryFetch", () => {
  it("adds the headers to every request, keeps the caller's, and reads the turn per request", async () => {
    const seen: Headers[] = [];
    const base = vi.fn(
      async (_input: string | URL | Request, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        return new Response("{}");
      },
    );
    const fetchWith = memoryFetch(caller, base as unknown as typeof fetch);
    setMemoryTurn(1);
    await fetchWith(layer.url, {
      method: "POST",
      headers: { accept: "application/json" },
    });
    setMemoryTurn(2);
    await fetchWith(layer.url, { method: "POST" });
    expect(seen[0]?.get("accept")).toBe("application/json");
    expect(seen[0]?.get("x-mem-role")).toBe("developer");
    expect(seen[0]?.get("x-mem-turn")).toBe("1");
    expect(seen[1]?.get("x-mem-turn")).toBe("2");
    expect(base.mock.calls[1]?.[1]?.method).toBe("POST");
  });
});

function client(text: string | Error): MemoryClient & { closed: number } {
  return {
    closed: 0,
    async getPrompt({ name }) {
      expect(name).toBe("startup");
      if (text instanceof Error) throw text;
      return { messages: [{ content: { type: "text", text } }] };
    },
    async close() {
      this.closed += 1;
    },
  };
}

describe("fetchMemoryStartup", () => {
  it("returns the startup text, connecting through the header fetch", async () => {
    const c = client("You remember that:\n\n## Memory digest\n\nfacts\n");
    const seen: Headers[] = [];
    const fetchImpl = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      seen.push(new Headers(init?.headers));
      return new Response("{}");
    }) as typeof fetch;
    const text = await fetchMemoryStartup(layer, caller, {
      fetchImpl,
      connect: async (url, fetchWith) => {
        expect(url).toBe(layer.url);
        await fetchWith(url, {});
        return c;
      },
    });
    expect(text).toBe("You remember that:\n\n## Memory digest\n\nfacts");
    expect(seen[0]?.get("x-mem-session")).toBe("s-abc");
    expect(c.closed).toBe(1);
  });

  it("logs one line and returns nothing when the service fails", async () => {
    const lines: string[] = [];
    const c = client(new Error("boom"));
    const text = await fetchMemoryStartup(layer, caller, {
      connect: async () => c,
      log: (line) => lines.push(line),
    });
    expect(text).toBe("");
    expect(lines).toEqual(["memory: startup failed: boom"]);
    expect(c.closed).toBe(1);
  });

  it("gives up after the timeout", async () => {
    const lines: string[] = [];
    const text = await fetchMemoryStartup(layer, caller, {
      connect: () => new Promise<MemoryClient>(() => {}),
      timeoutMs: 10,
      log: (line) => lines.push(line),
    });
    expect(text).toBe("");
    expect(lines).toEqual(["memory: startup failed: no answer in 10 ms"]);
  });

  it("closes a client that connects after the timeout, and aborts the request", async () => {
    const c = client("late");
    let signal: AbortSignal | undefined;
    let release: (c: MemoryClient) => void = () => {};
    const text = await fetchMemoryStartup(layer, caller, {
      connect: (_url, fetchWith) => {
        const base = fetchWith as typeof fetch;
        void base(layer.url, {}).catch(() => undefined);
        return new Promise<MemoryClient>((resolve) => (release = resolve));
      },
      fetchImpl: (async (
        _input: string | URL | Request,
        init?: RequestInit,
      ) => {
        signal = init?.signal ?? undefined;
        return new Response("{}");
      }) as typeof fetch,
      timeoutMs: 10,
      log: () => {},
    });
    expect(text).toBe("");
    expect(signal?.aborted).toBe(true);
    release(c);
    await new Promise((r) => setTimeout(r, 0));
    expect(c.closed).toBe(1);
  });

  it("gives up when the caller's signal aborts", async () => {
    const lines: string[] = [];
    const ctl = new AbortController();
    const pending = fetchMemoryStartup(layer, caller, {
      connect: () => new Promise<MemoryClient>(() => {}),
      signal: ctl.signal,
      log: (line) => lines.push(line),
    });
    ctl.abort();
    expect(await pending).toBe("");
    expect(lines).toHaveLength(1);
  });
});
