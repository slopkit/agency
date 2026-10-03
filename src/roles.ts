import { ALL_AGENT_ROLES, type AgentRole } from "./gitlab/labels.ts";

export const STEWARD_ROLE = "steward" as const;
export type StewardRole = typeof STEWARD_ROLE;

/** Roles that can be named/dispatched (the six MR roles plus the steward). */
export type KitRole = AgentRole | StewardRole;

export const ALL_KIT_ROLES: readonly KitRole[] = [
  ...ALL_AGENT_ROLES,
  STEWARD_ROLE,
] as const;

export function isKitRole(value: string): value is KitRole {
  return (ALL_KIT_ROLES as readonly string[]).includes(value);
}

export function isAgentRole(value: string): value is AgentRole {
  return (ALL_AGENT_ROLES as readonly string[]).includes(value);
}
