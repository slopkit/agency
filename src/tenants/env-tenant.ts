/**
 * The tenant a self-hosted relay is, built from the variables it already has.
 *
 * SlopKit's own relay runs on `gitlab.techtailors.net` with one GitLab user per
 * role (`bot-<role>`, PAT in `KIT_TOKEN_<ROLE>`), the group token for shared
 * work, `KIT_WEBHOOK_TOKEN` on inbound hooks and one Rig runtime. This module
 * spells that setup as a tenant, so code that moves onto tenants keeps reading
 * the same variables until a database or an OpenBao entry says otherwise.
 */
import { AGENT_IDENTITIES, type IdentityRole } from "../agents/identities.ts";
import { gitlabApiUrl, gitlabBaseUrl } from "../gitlab/env.ts";
import { secretStoreFromEnv } from "./secrets.ts";
import { tokenProvider, type TokenProvider } from "./tokens.ts";
import type { ForgeConnection, ForgeIdentity, Tenant } from "./types.ts";

export const ENV_TENANT_ID = "default";

/**
 * GitLab's generated access-token users (`group_<n>_bot_<name>`,
 * `project_<n>_bot_<name>`) and other `_bot_` machine names; the same rule
 * `isMachineUsername` applies today.
 */
const GITLAB_MACHINE_PATTERN =
  "(?:^|_)bot(?:_|$)|_bot_|(?:group|project)_\\d+_bot_?";

export function envForgeConnection(
  env: NodeJS.ProcessEnv = process.env,
): ForgeConnection {
  const roles: Partial<Record<IdentityRole, ForgeIdentity>> = {};
  for (const identity of AGENT_IDENTITIES) {
    roles[identity.role] = {
      username: identity.username,
      tokenRef: `env://${identity.tokenVar}`,
    };
  }
  const webhookVar = (env.KIT_WEBHOOK_TOKEN ?? "").trim()
    ? "KIT_WEBHOOK_TOKEN"
    : (env.GITLAB_WEBHOOK_TOKEN ?? "").trim()
    ? "GITLAB_WEBHOOK_TOKEN"
    : "KIT_WEBHOOK_TOKEN";
  return {
    id: "gitlab",
    tenantId: ENV_TENANT_ID,
    forge: "gitlab",
    apiUrl: gitlabApiUrl(env),
    webUrl: gitlabBaseUrl(env),
    identityMode: "machine-users",
    roles,
    service: { tokenRef: "env://GITLAB_GROUP_ACCESS_TOKEN" },
    machineUsernames: ["kit-relay"],
    machinePattern: GITLAB_MACHINE_PATTERN,
    webhookSecretRef: `env://${webhookVar}`,
  };
}

export function envTenant(env: NodeJS.ProcessEnv = process.env): Tenant {
  const runtimeUrl = (env.RIG_RUNTIME_URL ?? "").trim().replace(/\/$/, "");
  return {
    id: ENV_TENANT_ID,
    name: ENV_TENANT_ID,
    connections: [envForgeConnection(env)],
    runtimes: runtimeUrl
      ? [{ name: "default", url: runtimeUrl, tokenRef: "env://RIG_RUNTIME_TOKEN" }]
      : [],
    ...(runtimeUrl ? { defaultRuntime: "default" } : {}),
  };
}

/** The env connection's tokens, read through the env (and OpenBao) store. */
export function envTokenProvider(
  env: NodeJS.ProcessEnv = process.env,
): TokenProvider {
  return tokenProvider(envForgeConnection(env), secretStoreFromEnv(env));
}
