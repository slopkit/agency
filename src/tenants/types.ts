/**
 * Tenants and their forge connections.
 *
 * A tenant is whoever runs the agent team: SlopKit itself on a self-hosted
 * relay, or one customer of the hosted relay. It holds one or more forge
 * connections and the Rig runtimes its sessions may use. Nothing here holds a
 * secret: credentials are references a `SecretStore` resolves when a call or a
 * session needs them (see `./secrets.ts`).
 */
import type { IdentityRole } from "../agents/identities.ts";
import type { ForgeKind } from "../forge/types.ts";

/**
 * How a connection's roles act on the forge.
 *
 * - `single`: one identity (a GitHub App, a GitLab project or group access
 *   token) acts for every role; the role is named in each comment's header.
 * - `per-role`: one App or access token per role.
 * - `machine-users`: one ordinary account per role, with a PAT the tenant
 *   supplies. SlopKit's own GitLab runs this way (`bot-<role>`).
 */
export type IdentityMode = "single" | "per-role" | "machine-users";

/** An account the connection acts as, and where its credential lives. */
export type ForgeIdentity = {
  /** The forge username, e.g. `bot-reviewer` or `agency[bot]`. */
  username: string;
  /**
   * A secret reference, e.g. `env://KIT_TOKEN_REVIEWER`. With `appId` it
   * names the GitHub App's private key, and tokens are installation tokens
   * minted from it.
   */
  tokenRef: string;
  /** The GitHub App this identity is (`single` and `per-role` on GitHub). */
  appId?: string;
};

export type ForgeConnection = {
  id: string;
  tenantId: string;
  forge: ForgeKind;
  /** REST base, e.g. `https://gitlab.example/api/v4` or `https://api.github.com`. */
  apiUrl: string;
  /** Web base for links and clone URLs, e.g. `https://gitlab.example`. */
  webUrl: string;
  identityMode: IdentityMode;
  /** The `single` mode's one identity. */
  shared?: ForgeIdentity;
  /** The `per-role` and `machine-users` modes' identity per role. */
  roles?: Partial<Record<IdentityRole, ForgeIdentity>>;
  /**
   * The identity for work that belongs to no role (label bookkeeping, the
   * memory repo): the group token on SlopKit's GitLab. Falls back to `shared`.
   */
  service?: { username?: string; tokenRef: string; appId?: string };
  /**
   * Usernames that are ours but act for no role, so a note they write is
   * never read as a person's request (the relay's own account). Matched
   * case-insensitively.
   */
  machineUsernames?: string[];
  /**
   * A regular expression (source, matched case-insensitively) for machine
   * accounts whose names the forge generates, so the tenant cannot list them:
   * GitLab's `group_<n>_bot_*` and `project_<n>_bot_*` access-token users.
   */
  machinePattern?: string;
  /** Secret reference for the webhook token or HMAC secret. */
  webhookSecretRef?: string;
  /**
   * Where the tenant's memory repo lives: a GitLab group (`kit-memory` in it)
   * or a GitHub organisation (`agency-memory` in it).
   */
  memoryNamespace?: string;
  /**
   * When the relay runs each daily role for this connection's projects, as
   * `HH:MM` UTC (every project at that minute), `HH:MM-HH:MM` (each project at
   * its own minute in the range), or `false` for never. Absent jobs keep their
   * default window (`DEFAULT_WINDOWS` in `src/scheduler/jobs.ts`).
   */
  schedule?: Partial<
    Record<"steward" | "indexer" | "guardian" | "janitor" | "documenter-sweep", string | false>
  >;
};

/** A Rig runtime a tenant registered; projects pick one by `name`. */
export type RuntimeRegistration = {
  name: string;
  url: string;
  /** The runtime API token. */
  tokenRef: string;
  /**
   * The token the runtime's agent webhooks accept (`x-gitlab-token` on
   * `/v1/agents/<agent>/webhooks/…`), when the runtime checks one.
   */
  triggerTokenRef?: string;
};

export type Tenant = {
  id: string;
  name: string;
  connections: ForgeConnection[];
  runtimes: RuntimeRegistration[];
  /** The runtime a project gets when its config names none. */
  defaultRuntime?: string;
  /**
   * The hosted relay's mark for a tenant whose GitHub App installation is
   * suspended: its deliveries wake nothing until it is unsuspended.
   */
  suspended?: boolean;
  /** When the tenant was first stored (hosted: when its account was admitted). */
  createdAt?: string;
};
