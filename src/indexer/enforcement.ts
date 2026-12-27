/**
 * Whether an indexer session enforces its page checks, or only reports them.
 *
 * The switch is configuration per project, read once when the session is
 * created: `KIT_INDEXER_ENFORCED_PROJECTS` is a comma list of `group/project`
 * paths, the same per-project, group-level shape `KIT_FEEDBACK_PROJECTS` and
 * `KIT_MEMORY_TIERED_PROJECTS` use. The resolved state rides in the session's
 * create env as `KIT_INDEXER_ENFORCED=1`, so a running session never changes
 * state. Absent or empty is dry run: a failing check is reported and the page
 * is still written.
 */
import { commaListIncludes } from "../util/comma-list.ts";

/** Creator configuration: a comma list of the projects whose checks refuse. */
export const INDEXER_ENFORCED_PROJECTS_ENV = "KIT_INDEXER_ENFORCED_PROJECTS";
/** The session's resolved state: `1` when enforced, absent otherwise. */
export const INDEXER_ENFORCED_ENV = "KIT_INDEXER_ENFORCED";

/** True when `projectPath` is named as enforced in the creator's config. */
export function indexerProjectEnforced(
  projectPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const path = (projectPath ?? "").trim() || env.CI_PROJECT_PATH?.trim() || "";
  if (!path) return false;
  return commaListIncludes(env[INDEXER_ENFORCED_PROJECTS_ENV], path);
}

/** The create-env fragment that carries a project's enforced state. */
export function indexerEnforcementCreateEnv(
  projectPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return indexerProjectEnforced(projectPath, env)
    ? { [INDEXER_ENFORCED_ENV]: "1" }
    : {};
}

/** True when the session was created on an enforced project; absent is dry run. */
export function indexerSessionEnforced(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = env[INDEXER_ENFORCED_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true";
}
