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
import { errorMessage } from "../errors.ts";
import { AGENT_IDENTITIES } from "../agents/identities.ts";
import { ALL_KIT_ROLES } from "../roles.ts";
import { roleRigTokenVar } from "../runtime/rig-tokens.ts";
import { SESSION_NAMESPACE_VAR } from "../runtime/session-namespace.ts";
import { isHosted, OWN_RUNTIME } from "./hosted.ts";
import { identityFor } from "./identities.ts";
import { githubMemoryGroup } from "./memory-repo.ts";
import type { SecretStore } from "./secrets.ts";
import { tenantNamespace, tenantRuntimeTokens } from "./tenant-runtime-token.ts";
import { tokenProvider, type TokenProvider } from "./tokens.ts";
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
  // A hosted relay's handlers must know it, so they never hand the relay's
  // own database to a tenant's session (`relayDsnForSession`).
  "KIT_HOSTED",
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

/**
 * On GitHub the handler's env names the forge (`KIT_FORGE=github`), its API
 * and web URLs, and carries the service token as `GITLAB_TOKEN`: the relay
 * reads its own forge token under that one name on either forge. A GitHub App
 * mints tokens per repository, so a GitHub env is built for one `repo`.
 */
export async function connectionEnv(opts: {
  base: NodeJS.ProcessEnv;
  connection: ForgeConnection;
  runtime: RuntimeRegistration | null;
  secrets: SecretStore;
  /** `owner/repo`; required on GitHub when an identity is an App. */
  repo?: string;
  tokens?: TokenProvider;
  /** For minting a hosted tenant's runtime tokens (tests). */
  fetchFn?: typeof fetch;
}): Promise<NodeJS.ProcessEnv> {
  const { base, connection, runtime, secrets, repo } = opts;
  const github = connection.forge === "github";
  const out: NodeJS.ProcessEnv = {};
  for (const name of KEEP) {
    const value = base[name];
    if (value !== undefined) out[name] = value;
  }
  const set = (name: string, value: string | null | undefined) => {
    if (value) out[name] = value;
  };

  if (github) {
    set("KIT_FORGE", "github");
    set("GITHUB_API_URL", connection.apiUrl.replace(/\/+$/, ""));
    set("KIT_FORGE_WEB_URL", connection.webUrl.replace(/\/+$/, ""));
    set("GITHUB_REPOSITORY", repo);
  } else {
    set("GITLAB_HOST", new URL(connection.webUrl).host);
  }
  set("KIT_IDENTITY_MODE", connection.identityMode);
  const tokens = opts.tokens ?? tokenProvider(connection, secrets);
  const service = await tokens.service(repo);
  set("GITLAB_TOKEN", service);
  if (!github) set("GITLAB_GROUP_ACCESS_TOKEN", service);
  for (const identity of AGENT_IDENTITIES) {
    if (!identityFor(connection, identity.role)) continue;
    set(identity.tokenVar, await tokens.forRole(identity.role, repo));
  }
  set("KIT_WEBHOOK_TOKEN", await tokens.webhookSecret());
  set("KIT_WEBHOOK_URL", connectionHookUrl(base, connection));
  // GitHub memory is `<org>/agency-memory`, named only once it exists.
  if (github) {
    set(
      "KIT_MEMORY_GROUP",
      await githubMemoryGroup({
        connection,
        repo,
        token: service,
        ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      }),
    );
  } else {
    set("KIT_MEMORY_GROUP", connection.memoryNamespace);
  }

  if (runtime && isHosted(base) && runtime.name !== OWN_RUNTIME) {
    // A runtime the hosted relay shares between tenants: the handler gets the
    // tenant's own tokens, never the runtime's administrative one
    // (`tenant-runtime-token.ts`). Without them it gets no runtime token, and
    // its dispatches fail instead of running as the runtime's operator.
    set("RIG_RUNTIME_URL", runtime.url);
    try {
      const own = await tenantRuntimeTokens({
        tenantId: connection.tenantId,
        runtime,
        secrets,
        ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      });
      for (const role of ALL_KIT_ROLES) set(roleRigTokenVar(role), own.session);
      // That token's bag is empty: each session still gets its forge token
      // (the per-repo App token on GitHub) in its env.
      set("KIT_RIG_TOKEN_BAG", "none");
      // Its session names are its own on the shared runtime.
      set(SESSION_NAMESPACE_VAR, tenantNamespace(connection.tenantId));
      set("RIG_RUNTIME_TOKEN", own.manage);
      set("KIT_RUNTIME_CONTROL_TOKEN", own.manage);
      set("KIT_RUNTIME_TENANT_LABEL", own.label);
    } catch (err) {
      console.error(
        `relay: connection ${connection.id}: no runtime token for tenant ` +
          `${connection.tenantId} on ${runtime.name}: ${errorMessage(err)}`,
      );
    }
    if (runtime.triggerTokenRef) {
      set("GITLAB_WEBHOOK_TOKEN", await secrets.get(runtime.triggerTokenRef));
    }
  } else if (runtime) {
    // A self-hosted relay's runtime, or a hosted tenant's own: the runtime is
    // the tenant's, so its token is too.
    set("RIG_RUNTIME_URL", runtime.url);
    set("RIG_RUNTIME_TOKEN", await secrets.get(runtime.tokenRef));
    if (runtime.triggerTokenRef) {
      set("GITLAB_WEBHOOK_TOKEN", await secrets.get(runtime.triggerTokenRef));
    }
  }
  return out;
}
