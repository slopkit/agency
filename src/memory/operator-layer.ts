/**
 * The operator's memory tools on rig's memory services. The operator runs on
 * OpenCode, not Flue, so it mounts no MCP server: its `memory-*` tools call
 * the mem service themselves when the session is on the layer backend and the
 * agent points OpenCode at the service (`MEM_MCP_URL`, `MEM_ASK_MCP_URL` on
 * `services.opencode.env`). Off the layer they keep the built-in path.
 */
import { memoryLayerFromEnv } from "./backend.ts";
import { callMemoryTool, type MemoryCallCaller } from "./mcp-call.ts";

/** mem pulls, commits and pushes under its store lock; allow for retries. */
const MEM_TIMEOUT_MS = 120_000;
/**
 * The first ask of a refresh window starts the shared memory-ask session and
 * loads the memory; the service itself gives up after MEM_ASK_TIMEOUT_MS
 * (600 s) and answers with an error.
 */
const ASK_TIMEOUT_MS = 620_000;

function operatorCaller(env: NodeJS.ProcessEnv): MemoryCallCaller {
  return {
    harness: "opencode",
    session: env.RIG_SESSION_ID?.trim() ?? "",
    role: "operator",
  };
}

function render(out: { text: string; error: string }): string {
  return out.error ? `error: ${out.error}` : out.text;
}

/**
 * One flat-wiki tool (`read`, `write`, `grep`, `list`) on the mem service, or
 * null when this session has no mem service and the caller should use the
 * built-in path.
 */
export async function operatorMemoryCall(
  tool: "read" | "write" | "grep" | "list",
  args: Record<string, unknown>,
  opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): Promise<string | null> {
  const env = opts.env ?? process.env;
  const layer = memoryLayerFromEnv(env);
  if (!layer) return null;
  const out = await callMemoryTool(layer.url, tool, args, {
    caller: operatorCaller(env),
    timeoutMs: MEM_TIMEOUT_MS,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  return render(out);
}

/** `ask` on the memory services, or why this session cannot ask. */
export async function operatorMemoryAsk(
  question: string,
  opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const env = opts.env ?? process.env;
  const layer = memoryLayerFromEnv(env);
  if (!layer?.askUrl) {
    return "error: ask is not available in this session: it needs the memory layer backend and an ask token (MEM_ASK_TOKEN). Use memory-grep instead.";
  }
  const out = await callMemoryTool(layer.askUrl, "ask", { question }, {
    caller: operatorCaller(env),
    timeoutMs: ASK_TIMEOUT_MS,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  return render(out);
}
