import { identityForRole } from "./identities.ts";

/**
 * The forge username a role acts as.
 *
 * A known role reads its identity from the catalogue; an arbitrary role string
 * keeps the `bot-<role>` spelling for callers that only carry a label or a
 * note author. One lookup, so the catalogue name and the fallback cannot part.
 */
export function agentUsernameForRole(role: string): string {
  return identityForRole(role)?.username ?? `bot-${role}`;
}
