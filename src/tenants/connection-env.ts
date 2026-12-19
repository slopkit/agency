/**
 * The environment a relay handler runs with for one stored connection.
 *
 * The relay's webhook path reads its settings from an env object: the GitLab
 * host and tokens, the role PATs, the runtime, the memory group. A stored
 * connection gets its own env built from its secrets, so all of that code
 * serves the connection unchanged, and nothing of the relay's own tenant
 * leaks into it: the result starts from an allowlist of operational settings,
 * not from the process env, so SlopKit's tokens, model keys and memory group
 * are never present.
 *
 * Secrets resolved here stay in this object, in memory. They reach a session
 * the same way the env tenant's do, as create-time forwards.
 */
import { AGENT_IDENTITIES } from "../agents/identities.ts";
import { identityFor } from "./identities.ts";
import type { SecretStore } from "./secrets.ts";
import { tokenProvider } from "./tokens.ts";
import type { ForgeConnection, RuntimeRegistration } from "./types.ts";

/** Process settings every handler keeps: none of them belongs to a tenant. */
const KEEP = [
  "PATH",
  "HOME",
  "TZ",
  "LANG",
  "NODE_ENV",
  "NODE_OPTIONS",
  "PORT",
  "FLUE_DATABASE_URL",
  "DATABASE_URL",
  "FLUE_PG_POOL_MAX",
  "RELAY_GIT_COMMIT",
  "RELAY_PUBLIC_ORIGIN",
  "RELAY_ALLOWED_ORIGINS",
  // Where the agents' own code is cloned from: the same for every tenant.
  "KIT_AGENCY_REPO_URL",
  "KIT_OPERATOR_REPO_URL",
  "KIT_JANITOR_REPO_URL",
] as const;

/** The public URL a connection's hooks point at: `<origin>/hooks/gitlab/<id>`. */
export function connectionHookUrl(
  base: NodeJS.ProcessEnv,
  connection: ForgeConnection,
): string {
  const configured = (base.KIT_WEBHOOK_URL || "").trim()
    .replace(/\/hooks\/[a-z]+(?:\/[a-z0-9-]+)?\/?$/, "");
  const origin = configured || (base.RELAY_PUBLIC_ORIGIN || "").trim();
  if (!origin) return "";
  return `${origin.replace(/\/+$/, "")}/hooks/${connection.forge}/${connection.id}`;
}

export async function connectionEnv(opts: {
  base: NodeJS.ProcessEnv;
  connection: ForgeConnection;
  runtime: RuntimeRegistration | null;
  secrets: SecretStore;
}): Promise<NodeJS.ProcessEnv> {
  const { base, connection, runtime, secrets } = opts;
  if (connection.forge !== "gitlab") {
    throw new Error(`connection ${connection.id}: ${connection.forge} has no relay handler yet`);
  }
  const out: NodeJS.ProcessEnv = {};
  for (const name of KEEP) {
    const value = base[name];
    if (value !== undefined) out[name] = value;
  }
  const set = (name: string, value: string | null | undefined) => {
    if (value) out[name] = value;
  };

  set("GITLAB_HOST", new URL(connection.webUrl).host);
  set("KIT_IDENTITY_MODE", connection.identityMode);
  const tokens = tokenProvider(connection, secrets);
  const service = await tokens.service();
  set("GITLAB_TOKEN", service);
  set("GITLAB_GROUP_ACCESS_TOKEN", service);
  for (const identity of AGENT_IDENTITIES) {
    if (!identityFor(connection, identity.role)) continue;
    set(identity.tokenVar, await tokens.forRole(identity.role));
  }
  set("KIT_WEBHOOK_TOKEN", await tokens.webhookSecret());
  set("KIT_WEBHOOK_URL", connectionHookUrl(base, connection));
  set("KIT_MEMORY_GROUP", connection.memoryNamespace);

  if (runtime) {
    set("RIG_RUNTIME_URL", runtime.url);
    set("RIG_RUNTIME_TOKEN", await secrets.get(runtime.tokenRef));
    if (runtime.triggerTokenRef) {
      set("GITLAB_WEBHOOK_TOKEN", await secrets.get(runtime.triggerTokenRef));
    }
  }
  return out;
}
