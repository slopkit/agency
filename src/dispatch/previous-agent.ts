import { identityForRole } from "../agents/identities.ts";
import type { KitRole } from "../roles.ts";
import { isKitRole } from "../roles.ts";

/**
 * Map a `kit-<role>` GitLab username to a dispatchable kit role.
 * Steward is dispatchable; debugger and unknown users return null.
 */
export function roleFromKitUsername(username: string | undefined): KitRole | null {
  if (!username) return null;
  const normalized = username.trim().toLowerCase();
  if (!normalized.startsWith("kit-")) return null;
  const identity = identityForRole(normalized.replace(/^kit-/, ""));
  if (!identity) return null;
  return isKitRole(identity.role) ? identity.role : null;
}
