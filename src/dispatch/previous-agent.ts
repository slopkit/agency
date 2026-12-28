import { AGENT_IDENTITIES } from "../agents/identities.ts";
import type { KitRole } from "../roles.ts";
import { isKitRole } from "../roles.ts";

/**
 * Map a `bot-<role>` GitLab username to a dispatchable kit role.
 * Steward is dispatchable; debugger and unknown users return null.
 */
export function roleFromAgentUsername(username: string | undefined): KitRole | null {
  if (!username) return null;
  const normalized = username.trim().toLowerCase();
  const identity = AGENT_IDENTITIES.find((i) => i.username === normalized);
  if (!identity || !isKitRole(identity.role)) return null;
  return identity.role;
}
