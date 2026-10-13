import { ALL_AGENT_ROLES, type AgentRole } from "./gitlab/labels.ts";

export const STEWARD_ROLE = "steward" as const;
export type StewardRole = typeof STEWARD_ROLE;

/**
 * The operator is an OpenCode role, not a Flue agent: it has no status-machine
 * edges, so it is not an `AgentRole`. It is reachable by `@kit-operator`
 * mention only — no label set ever names it.
 */
export const OPERATOR_ROLE = "operator" as const;
export type OperatorRole = typeof OPERATOR_ROLE;

/** Roles that can be named/dispatched (the six MR roles plus steward/operator). */
export type KitRole = AgentRole | StewardRole | OperatorRole;

export const ALL_KIT_ROLES: readonly KitRole[] = [
  ...ALL_AGENT_ROLES,
  STEWARD_ROLE,
  OPERATOR_ROLE,
] as const;

export function isKitRole(value: string): value is KitRole {
  return (ALL_KIT_ROLES as readonly string[]).includes(value);
}

export function isAgentRole(value: string): value is AgentRole {
  return (ALL_AGENT_ROLES as readonly string[]).includes(value);
}
