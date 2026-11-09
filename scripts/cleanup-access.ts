/**
 * What each cleanup sweep needs, and what to tell a human when it is short.
 *
 * `cleanup-projects` archives (Maintainer) and `remove-archived-projects`
 * deletes (Owner). Both read the token's level on one project before a dry run
 * and both print a hint on their first 403. The two copies drifted: the archive
 * sweep printed "token lacks Owner" because it copied the delete sweep's
 * sentence. One table, one place, so an action's level and its sentence cannot
 * disagree.
 *
 * No I/O and no Node built-ins: both scripts run under
 * `node --experimental-strip-types` and their tests inject `fetchImpl`, so this
 * module only composes strings from what they already hold.
 */

export type CleanupAction = "archive" | "delete";

export type AccessRule = {
  action: CleanupAction;
  /** The action as the subject of a sentence: "archiving needs …". */
  gerund: string;
  /** The role that grants the minimum level. */
  role: string;
  /** GitLab access levels: Guest 10, Reporter 20, Developer 30, Maintainer 40, Owner 50. */
  minimum: number;
};

export const CLEANUP_ACCESS: Record<CleanupAction, AccessRule> = {
  archive: { action: "archive", gerund: "archiving", role: "Maintainer", minimum: 40 },
  delete: { action: "delete", gerund: "deleting", role: "Owner", minimum: 50 },
};

export type ProbeBody = {
  permissions?: {
    project_access?: { access_level?: number | null } | null;
    group_access?: { access_level?: number | null } | null;
  } | null;
};

/**
 * The level the probe body reports, or `null` when it reports no number.
 *
 * `project_access` is null on a project reached through group membership, where
 * `group_access` carries the level — the shape a nightly token is most likely to
 * hit, and the one a `project_access`-only read turns into a false "unread".
 * Reading both means a wrong guess degrades to `unread`, which fails nothing,
 * rather than to a green verdict on a token that cannot act.
 */
export function readAccessLevel(body: ProbeBody | null | undefined): number | null {
  // A body that is not an object is a listing shape this code does not
  // understand; it reads as unknown rather than crashing the probe.
  if (!body) return null;
  const levels = [
    body.permissions?.project_access?.access_level,
    body.permissions?.group_access?.access_level,
  ].filter((level): level is number => typeof level === "number" && Number.isFinite(level));
  return levels.length ? Math.max(...levels) : null;
}

/**
 * The extra probe line a dry run prints when the level it read is below what the
 * run needs. Names the level, the minimum, the action, and the group.
 */
export function shortfallLine(
  rule: AccessRule,
  level: number,
  groupPath: string,
): string {
  return (
    `probe: access_level ${level} is below the ${rule.minimum} this run needs to ${rule.action}` +
    ` — ${rule.gerund} needs ${rule.role} on ${groupPath}, and grants are a human action`
  );
}

/**
 * The one line a real run prints on its first 403. Composed from the group name
 * and a fixed role word, so it never carries the token.
 */
export function grantHint(rule: AccessRule, groupPath: string): string {
  return `hint: token lacks ${rule.role} on ${groupPath} — grants are a human action`;
}
