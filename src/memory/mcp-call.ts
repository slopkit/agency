/**
 * One MCP `tools/call` to a memory-layer service (rig `memory-services`: the
 * mem service at `MEM_MCP_URL`, `ask` at `MEM_ASK_MCP_URL`), for a harness
 * that has no MCP client of its own: the operator's OpenCode tools.
 *
 * Both services answer streamable HTTP statelessly, with a JSON body, so one
 * POST per call is the whole protocol: no `initialize`, no session id. Plain
 * `fetch` and local imports only, so the operator kit can mirror it.
 */
import { errorMessage } from "../errors.ts";

/** The headers mem logs a call under (`mem mcp --http`). */
export type MemoryCallCaller = {
  harness: string;
  session: string;
  role: string;
  /** The session round, when the harness has one (`x-mem-turn`). */
  turn?: number;
};

export type MemoryCallResult = { text: string; error: string };

type JsonRpcReply = {
  result?: {
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string };
};

/**
 * Call `tool` with `args` at `url`. Never throws: a transport failure, a
 * JSON-RPC error and a tool error all come back as `error`, the tool's text
 * (if any) as `text`.
 */
export async function callMemoryTool(
  url: string,
  tool: string,
  args: Record<string, unknown>,
  opts: {
    caller?: MemoryCallCaller;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<MemoryCallResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (opts.caller) {
    headers["x-mem-harness"] = opts.caller.harness;
    if (opts.caller.session) headers["x-mem-session"] = opts.caller.session;
    headers["x-mem-role"] = opts.caller.role;
    if (opts.caller.turn && opts.caller.turn > 0) {
      headers["x-mem-turn"] = String(opts.caller.turn);
    }
  }
  let reply: JsonRpcReply;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool, arguments: args },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.text();
    if (!res.ok) {
      return {
        text: "",
        error: `memory service ${tool}: HTTP ${res.status}${body ? `: ${body.slice(0, 300)}` : ""}`,
      };
    }
    reply = JSON.parse(body) as JsonRpcReply;
  } catch (err) {
    return { text: "", error: `memory service ${tool}: ${errorMessage(err)}` };
  }
  if (reply.error) {
    return {
      text: "",
      error: `memory service ${tool}: ${reply.error.message ?? "error"}`,
    };
  }
  const text = (reply.result?.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
  if (reply.result?.isError) {
    return { text: "", error: text || `memory service ${tool} failed` };
  }
  return { text, error: "" };
}
