import { ALL_AGENT_ROLES, type AgentRole } from "./gitlab/labels.ts";

export const STEWARD_ROLE = "steward" as const;
export type StewardRole = typeof STEWARD_ROLE;

/**
 * The operator is an OpenCode role, not a Flue agent: it has no status-machine
 * edges, so it is not an `AgentRole`. It is reachable by `@bot-operator`
 * mention only — no label set ever names it.
 */
export const OPERATOR_ROLE = "operator" as const;
export type OperatorRole = typeof OPERATOR_ROLE;

/**
 * The indexer keeps each project's knowledge base true. Like the steward it has
 * no status-machine edge: its output is a wiki page, not a merge request.
 */
export const INDEXER_ROLE = "indexer" as const;
export type IndexerRole = typeof INDEXER_ROLE;

/** Roles that can be named/dispatched (the six MR roles plus the daily roles). */
export type KitRole = AgentRole | StewardRole | OperatorRole | IndexerRole;

export const ALL_KIT_ROLES: readonly KitRole[] = [
  ...ALL_AGENT_ROLES,
  STEWARD_ROLE,
  OPERATOR_ROLE,
  INDEXER_ROLE,
] as const;

export function isKitRole(value: string): value is KitRole {
  return (ALL_KIT_ROLES as readonly string[]).includes(value);
}

export function isAgentRole(value: string): value is AgentRole {
  return (ALL_AGENT_ROLES as readonly string[]).includes(value);
}
