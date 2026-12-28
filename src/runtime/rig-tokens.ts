/**
 * Rig child tokens: one runtime token per Agency role, minted under Agency's
 * own root token, whose secret bag holds the role's forge PAT.
 *
 * A role with `RIG_TOKEN_<ROLE>` set creates its sessions with that token: the
 * runtime puts the bag (`GITLAB_TOKEN`, and `GITHUB_TOKEN` on GitHub) into the
 * session, so the PAT is never sent in a create `env` or a trigger header, and
 * the session belongs to the role's token rather than to the administrative
 * one. A role without it keeps the administrative path (`RIG_RUNTIME_TOKEN`
 * plus the PAT in `env`): the variable's presence is the per-role switch, and
 * removing it is the rollback.
 *
 * `scripts/rig-child-tokens.ts` mints the tokens and writes their bags; see
 * `docs/rig-child-tokens.md`.
 */
import { forgeKindFromEnv } from "../forge/from-env.ts";
import { ALL_KIT_ROLES } from "../roles.ts";
import { parseAgencySessionName } from "./session.ts";

/** The variable holding a role's child token: `RIG_TOKEN_DEVELOPER`. */
export function roleRigTokenVar(role: string): string {
  return `RIG_TOKEN_${role.toUpperCase()}`;
}

/** The role's child token, trimmed; `undefined` when the role has none. */
export function roleRigToken(
  role: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const value = (env[roleRigTokenVar(role)] || "").trim();
  return value || undefined;
}

/**
 * Whether the role's child token carries its forge token in its secret bag,
 * so no create env or trigger header forwards one. Agency's own child tokens
 * do (`scripts/rig-child-tokens.ts mint` fills the bag). A hosted tenant's
 * session token does not: it is minted with an empty bag, and its handler env
 * says so with `KIT_RIG_TOKEN_BAG=none` (`connectionEnv`), so the per-repo
 * forge token still travels with each session.
 */
export function roleTokenInBag(
  role: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!roleRigToken(role, env)) return false;
  return (env.KIT_RIG_TOKEN_BAG || "").trim().toLowerCase() !== "none";
}

/** The Rig agent (image leaf) every session of `role` runs. */
export function roleAgentName(role: string): string {
  return `agency-${role}`;
}

/**
 * The bag entries a role's child token carries: the PAT under the names a
 * session reads it from. A GitHub session reads `GITHUB_TOKEN` as well (the
 * same value; see `roleCreateEnv`).
 */
export function roleBagSecretNames(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return forgeKindFromEnv(env) === "github"
    ? ["GITLAB_TOKEN", "GITHUB_TOKEN"]
    : ["GITLAB_TOKEN"];
}

const KIT_ROLES: ReadonlySet<string> = new Set(ALL_KIT_ROLES);

/**
 * The role an agent reference runs: `repo.slopkit.dev/agency-developer:latest`
 * and `agency-developer` are both `developer`. Null for any other agent.
 */
export function roleOfAgent(agent: string): string | null {
  const leaf = agent.split("/").pop() ?? agent;
  const base = leaf.split(/[@:]/)[0] ?? leaf;
  const match = /^agency-([a-z]+)$/.exec(base);
  return match?.[1] && KIT_ROLES.has(match[1]) ? match[1] : null;
}

/**
 * The role a session name belongs to, for every name `session.ts` builds: the
 * MR shape (`agency-<project>-<iid|push>-<role>`) and the role-first shapes
 * (`agency-steward-<date>`, `agency-operator-<id>`, `agency-guardian-…`).
 */
export function roleOfSessionName(name: string): string | null {
  // A hosted tenant's runtime name carries its namespace (`<ns>.agency-…`,
  // `session-namespace.ts`); the role is the plain name's.
  name = name.replace(/^[a-z0-9][a-z0-9-]*\./, "");
  const ref = parseAgencySessionName(name);
  if (ref && KIT_ROLES.has(ref.role)) return ref.role;
  const match = /^agency-([a-z]+)-/.exec(name);
  return match?.[1] && KIT_ROLES.has(match[1]) ? match[1] : null;
}

/**
 * The header that makes a trigger POST create the session as the role's child
 * token (so it gets the token's bag); empty for a role without one, or an agent
 * that is no Agency role.
 */
export function triggerAuthHeaders(
  agent: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const role = roleOfAgent(agent);
  const token = role ? roleRigToken(role, env) : undefined;
  return token ? { authorization: `Bearer ${token}` } : {};
}
