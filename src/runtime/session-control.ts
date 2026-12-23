/**
 * Session-control client factory — the Flue-free bridge between the operator's
 * `session_stop` tool and the Rig supervisor.
 *
 * The relay and the daily lanes build their clients per role
 * (`role-runtime.ts`); `session_stop` deletes another role's session, which no
 * role token may do. It uses the control token the relay minted for this
 * session (`KIT_SESSION_CONTROL_TOKEN`, `rig-mint.ts`), which manages Agency's
 * role sessions and nothing else; the session never holds the administrative
 * token. This module exposes a narrow slice of the client so the tool body
 * never imports the concrete client (or the relay) — the operator composes no
 * Flue layer and its import graph must stay clean.
 *
 * Nothing here may import `@flue/runtime`; the no-Flue guard test walks the
 * adapter's relative import graph and reaches this file.
 */
import { readFileSync } from "node:fs";
import { RuntimeClient, type RuntimeSession } from "@slopkit/runtime-client";
import { inNamespace, sessionNamespace } from "./session-namespace.ts";

/** The slice of the supervisor API `session_stop` needs. */
export type SessionControlClient = {
  list(): Promise<Array<{ id: string; name?: string; status: string }>>;
  delete(id: string): Promise<void>;
};

/**
 * Build a session-control client from the runtime env.
 *
 * Returns `null` when the runtime is not configured: `fromEnv` throws when
 * `RIG_RUNTIME_URL` or `KIT_SESSION_CONTROL_TOKEN` is falsy (empty string
 * included), so a half-set pair lands here too. Callers then return a "runtime
 * client not configured" result instead of throwing at the model.
 *
 * The operator session receives both variables through `operatorCreateEnv`,
 * forwarded as a pair for exactly this reason; a hand-started session that
 * passes no runtime env still lands here.
 */
export function sessionControlClientFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  readToken: (path: string) => string | undefined = readTokenFile,
): SessionControlClient | null {
  let client: RuntimeClient;
  try {
    client = RuntimeClient.fromEnv({
      RIG_RUNTIME_URL: env.RIG_RUNTIME_URL,
      RIG_RUNTIME_TOKEN: currentControlToken(env, readToken),
    });
  } catch {
    return null;
  }
  // A hosted tenant's sessions carry its namespace; the tool names plain ones.
  const ns = sessionNamespace(env);
  return {
    list: async () =>
      (await client.list())
        .map((s) => inNamespace(ns, s))
        .filter((s): s is RuntimeSession => s !== null),
    delete: (id) => client.delete(id),
  };
}

/**
 * Where the relay drops the session's current control token
 * (`$HOME/uploads/<this>`, `refreshOperatorControlToken`). The token in the
 * create env expires after a day; the relay writes a fresh one at each wake.
 */
export const CONTROL_TOKEN_UPLOAD = "kit/session-control-token";

function readTokenFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The uploaded token when there is one, else the create env's. */
export function currentControlToken(
  env: NodeJS.ProcessEnv,
  readToken: (path: string) => string | undefined = readTokenFile,
): string | undefined {
  const home = (env.HOME || "").trim();
  const uploaded = home ? (readToken(`${home}/uploads/${CONTROL_TOKEN_UPLOAD}`) || "").trim() : "";
  return uploaded || (env.KIT_SESSION_CONTROL_TOKEN || "").trim() || undefined;
}
