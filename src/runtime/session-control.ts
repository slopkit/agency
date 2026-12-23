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
import { RuntimeClient } from "@slopkit/runtime-client";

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
): SessionControlClient | null {
  let client: RuntimeClient;
  try {
    client = RuntimeClient.fromEnv({
      RIG_RUNTIME_URL: env.RIG_RUNTIME_URL,
      RIG_RUNTIME_TOKEN: env.KIT_SESSION_CONTROL_TOKEN,
    });
  } catch {
    return null;
  }
  return {
    list: () => client.list(),
    delete: (id) => client.delete(id),
  };
}
