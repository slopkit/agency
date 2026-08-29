import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KIT, STATUS, type AgentRole } from "../gitlab/labels.ts";

const avatarsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../identities/avatars",
);

/** Roles with a GitLab user identity (includes future debugger). */
export type IdentityRole = AgentRole | "debugger";

export type AgentIdentity = {
  role: IdentityRole;
  username: string;
  name: string;
  email: string;
  avatarPath: string;
  /** Group CI/CD variable that holds this agent's PAT. */
  tokenVar: string;
};

function identity(
  role: IdentityRole,
  displayFirst: string,
  avatarFile: string,
): AgentIdentity {
  const username = `kit-${role}`;
  const host = process.env.GITLAB_HOST || "gitlab.techtailors.net";
  return {
    role,
    username,
    name: `${displayFirst} (${role})`,
    email: `${username}@users.noreply.${host}`,
    avatarPath: join(avatarsDir, avatarFile),
    tokenVar: `KIT_TOKEN_${role.toUpperCase()}`,
  };
}

export const AGENT_IDENTITIES: readonly AgentIdentity[] = [
  identity("scaffolder", "Richard", "richard.png"),
  identity("planner", "Hermione", "hermione.png"),
  identity("developer", "Elliot", "elliot.png"),
  identity("reviewer", "Gilfoyle", "gilfoyle.png"),
  identity("tester", "Donna", "donna.png"),
  identity("debugger", "Sherlock", "sherlock.png"),
] as const;

export function identityForRole(role: string): AgentIdentity | undefined {
  return AGENT_IDENTITIES.find((i) => i.role === role);
}

/** Active CI agent roles (excludes debugger until wired). */
export const RUNTIME_AGENT_ROLES: readonly AgentRole[] = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
] as const;

export function isKitAgentUsername(username: string | undefined): boolean {
  return !!username && /^kit-[a-z0-9-]+$/i.test(username);
}

/**
 * Pick which agent should handle an MR from its labels.
 * Status roles win over kit:: type labels.
 */
export function roleFromLabels(labels: string[]): AgentRole | null {
  const set = new Set(labels);
  if (set.has(STATUS.readyForReview)) return "reviewer";
  if (set.has(STATUS.testing) || set.has(STATUS.approved)) return "tester";
  if (set.has(KIT.task)) {
    if (
      set.has(STATUS.ready) ||
      set.has(STATUS.changesRequested) ||
      set.has(STATUS.inProgress)
    ) {
      return "developer";
    }
    if (set.has(STATUS.draft)) return "planner";
  }
  if (set.has(KIT.epic) && set.has(STATUS.draft)) return "planner";
  if (set.has(KIT.spec)) return "scaffolder";
  return null;
}
