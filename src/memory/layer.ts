import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { errorMessage } from "../errors.ts";
import type { MemoryLayer } from "./backend.ts";

/**
 * Who calls the mem service: the session its reads are logged under and the
 * role whose `roles/<role>/` scope it may use.
 */
export type MemoryCaller = { session: string; role: string };

/**
 * The session round the next requests belong to (`x-mem-turn`). Module state
 * is enough: a Flue session service runs one agent instance per process.
 */
let turn = 0;

export function setMemoryTurn(next: number): void {
  turn = next;
}

export function memoryTurn(): number {
  return turn;
}

/** The headers mem reads its caller from (`mem mcp --http`). */
export function memoryHeaders(
  caller: MemoryCaller,
  at: number = memoryTurn(),
): Record<string, string> {
  return {
    "x-mem-harness": "flue",
    "x-mem-session": caller.session,
    "x-mem-role": caller.role,
    ...(at > 0 ? { "x-mem-turn": String(at) } : {}),
  };
}

/**
 * A fetch that sets the caller's headers on every request. Flue hands it to
 * the MCP transport (`useMcpConnection({ fetch })`); the turn is read per
 * request, so one connection serves every round of the session.
 */
export function memoryFetch(
  caller: MemoryCaller,
  base: typeof fetch = fetch,
): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(memoryHeaders(caller))) {
      headers.set(name, value);
    }
    return base(input, { ...init, headers });
  };
}

/** The part of the MCP client the startup fetch uses. */
export type MemoryClient = {
  getPrompt(params: { name: string }): Promise<{
    messages: Array<{ content: { type: string; text?: string } }>;
  }>;
  close(): Promise<void>;
};

export type ConnectMemory = (
  url: string,
  fetchImpl: typeof fetch,
) => Promise<MemoryClient>;

/** Connect the MCP SDK client Flue uses, over streamable HTTP. */
export const connectMemory: ConnectMemory = async (url, fetchImpl) => {
  const client = new Client({ name: "agency", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { fetch: fetchImpl }),
  );
  return client;
};

/**
 * The mem service's `startup` prompt — the memory digest a role wakes up
 * knowing. Best effort: a failure or a silent service costs one log line and
 * an empty digest, never the run.
 */
export async function fetchMemoryStartup(
  layer: MemoryLayer,
  caller: MemoryCaller,
  opts: {
    connect?: ConnectMemory;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    log?: (line: string) => void;
  } = {},
): Promise<string> {
  const connect = opts.connect ?? connectMemory;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const log = opts.log ?? ((line: string) => console.log(line));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer in ${timeoutMs} ms`)),
      timeoutMs,
    );
  });
  let client: MemoryClient | null = null;
  try {
    client = await Promise.race([
      connect(layer.url, memoryFetch(caller, opts.fetchImpl)),
      timeout,
    ]);
    const result = await Promise.race([
      client.getPrompt({ name: "startup" }),
      timeout,
    ]);
    return result.messages
      .map((m) => (m.content.type === "text" ? m.content.text ?? "" : ""))
      .filter(Boolean)
      .join("\n\n")
      .trim();
  } catch (error) {
    log(`memory: startup failed: ${errorMessage(error)}`);
    return "";
  } finally {
    clearTimeout(timer);
    if (client) await client.close().catch(() => undefined);
  }
}
