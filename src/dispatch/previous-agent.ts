import { AGENT_IDENTITIES } from "../agents/identities.ts";
import type { AgentRole } from "../gitlab/labels.ts";
import { ALL_AGENT_ROLES } from "../gitlab/labels.ts";

const AGENT_ROLE_SET = new Set<string>(ALL_AGENT_ROLES);

/** Map a `kit-<role>` GitLab username to a runtime agent role. */
export function roleFromKitUsername(username: string): AgentRole | null {
  const normalized = username.trim().toLowerCase();
  if (!normalized) return null;
  const identity = AGENT_IDENTITIES.find(
    (i) => i.username.toLowerCase() === normalized,
  );
  if (!identity) return null;
  if (!AGENT_ROLE_SET.has(identity.role)) return null;
  return identity.role as AgentRole;
}
