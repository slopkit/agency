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
 * assumes one agent instance per process: agency runs one rig session (one
 * Flue process) per project, MR and role, so no two callers share it.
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
    /** Abort with the run (`useAgentStart`'s `ctx.signal`). */
    signal?: AbortSignal;
    log?: (line: string) => void;
  } = {},
): Promise<string> {
  const connect = opts.connect ?? connectMemory;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const log = opts.log ?? ((line: string) => console.warn(line));
  const base = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const stop = (reason: Error) => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  const timer = setTimeout(
    () => stop(new Error(`no answer in ${timeoutMs} ms`)),
    timeoutMs,
  );
  const onAbort = () => stop(new Error("aborted"));
  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });
  const aborted = new Promise<never>((_, reject) => {
    const fail = () =>
      reject(new Error(errorMessage(controller.signal.reason)));
    if (controller.signal.aborted) fail();
    else controller.signal.addEventListener("abort", fail, { once: true });
  });
  // The race may settle on `aborted` alone; keep the loser from going unhandled.
  aborted.catch(() => undefined);
  const withSignal: typeof fetch = (input, init) =>
    base(input, { ...init, signal: controller.signal });
  let client: MemoryClient | null = null;
  let connecting: Promise<MemoryClient> | undefined;
  try {
    connecting = connect(layer.url, memoryFetch(caller, withSignal));
    client = await Promise.race([connecting, aborted]);
    const result = await Promise.race([
      client.getPrompt({ name: "startup" }),
      aborted,
    ]);
    return result.messages
      .map((m) => (m.content.type === "text" ? (m.content.text ?? "") : ""))
      .filter(Boolean)
      .join("\n\n")
      .trim();
  } catch (error) {
    log(`memory: startup failed: ${errorMessage(error)}`);
    return "";
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
    if (client) {
      await client.close().catch(() => undefined);
    } else {
      // connect() lost the race: close the client whenever it does arrive.
      void connecting?.then(
        (late) => late.close().catch(() => undefined),
        () => undefined,
      );
    }
    stop(new Error("done"));
  }
}
