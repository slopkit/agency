/**
 * `ask`: questions about a product's docs and CLI help, answered by a shared
 * session of rig's `oracle` agent that has read them (rig `layers/ask`,
 * slopkit/smartass). It does not depend on the session's memory backend.
 */

/** Flue's MCP server name for the layer's service: its tool is `mcp__ask__ask`. */
export const ASK_SERVER = "ask";
export const ASK_TOOLS = ["ask"];

/**
 * What a session needs to ask:
 *
 *   - `SMARTASS_TOKEN` — a rig JWT limited to `session:create` and `acp` on the
 *     oracle agent, its bag holding the oracle's model key. Never the runtime's
 *     administrative token. Every session gets the same one, which is what lets
 *     them share the oracles, and lets each read what the others asked. Rig lets
 *     a token that may prompt a session open a shell in it, so a session can
 *     also read that key: it is one made for this, with a spending limit.
 *   - `SMARTASS_RUNTIME_URL` — the runtime the oracles run on: the relay's own
 *     `SMARTASS_RUNTIME_URL`, else its `RIG_RUNTIME_URL`.
 *
 * Without the token or a runtime nothing is forwarded and the tool is not
 * mounted. Blank values are not forwarded.
 */
export function askCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const token = (env.SMARTASS_TOKEN ?? "").trim();
  const url = (env.SMARTASS_RUNTIME_URL ?? "").trim() || (env.RIG_RUNTIME_URL ?? "").trim();
  if (!token || !url) return {};
  return { SMARTASS_TOKEN: token, SMARTASS_RUNTIME_URL: url };
}

/** The `ask` service to mount, or null when the layer or the token is missing. */
export function askUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  return (env.SMARTASS_TOKEN?.trim() && env.ASK_MCP_URL?.trim()) || null;
}

/** A fetch that tells the service who asks, which the oracle's log records. */
export function askFetch(
  role: string,
  env: NodeJS.ProcessEnv = process.env,
  base: typeof fetch = fetch,
): typeof fetch {
  const caller = {
    "x-smartass-role": role,
    "x-smartass-session": env.RIG_SESSION_ID?.trim(),
    "x-smartass-session-name": env.RIG_SESSION_NAME?.trim(),
  };
  return (input, init) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(caller)) {
      if (value) headers.set(name, value);
    }
    return base(input, { ...init, headers });
  };
}

/** What the session's instructions say about the tool when it is mounted. */
export const ASK_INSTRUCTION = `- To learn how a SlopKit product works, call \`mcp__${ASK_SERVER}__ask\` (\`corpus\`, \`question\`) before you read its docs or its \`--help\`: an agent that has read all of them answers and names the doc. Ask one question at a time, in full sentences. Search the files yourself when you need exact text, the code, or something newer than the last release, and before you rely on an answer that the docs do not say something: that kind of answer is sometimes wrong.`;
