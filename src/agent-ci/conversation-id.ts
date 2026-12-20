/**
 * Stable Flue conversation id: one thread per GitLab MR (global id) + role.
 * History is kept across wakes/CI runs; do not include job id or project id.
 * Mode suffixes keep split / epic-split threads separate from normal agent runs.
 */
export function flueConversationId(opts: {
  mrId: number;
  role: string;
  mode?: string;
  commitSha?: string;
}): string {
  const sha = (opts.commitSha || "").trim();
  if (sha && (!Number.isFinite(opts.mrId) || opts.mrId <= 0)) {
    const short = sha.slice(0, 12);
    return `kit-push-${short}-${opts.role}`;
  }
  if (!Number.isFinite(opts.mrId) || opts.mrId <= 0) {
    throw new Error(`flueConversationId: mrId must be a positive GitLab MR id (got ${opts.mrId})`);
  }
  const base = `kit-mr-${opts.mrId}-${opts.role}`;
  if (opts.mode === "split") return `${base}-split`;
  if (opts.mode === "epic-split") return `${base}-epic-split`;
  return base;
}

function assertDate(caller: string, date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`${caller}: date must be YYYY-MM-DD (got ${date})`);
  }
}

/** A daily cron thread id for one role, scoped by project when it has one. */
function cronConversationId(
  caller: string,
  role: string,
  date: string,
  projectId?: string,
): string {
  assertDate(caller, date);
  return projectId === undefined
    ? `kit-cron-${role}-${date}`
    : `kit-cron-${role}-${projectId}-${date}`;
}

/** Daily steward cron thread, scoped by calendar date. */
export function stewardConversationId(date: string): string {
  return cronConversationId("stewardConversationId", "steward", date);
}

/** Daily guardian cron thread, scoped by project and calendar date. */
export function guardianConversationId(projectId: string, date: string): string {
  return cronConversationId("guardianConversationId", "guardian", date, projectId);
}

/** Daily documentation sweep thread, scoped by project and calendar date. */
export function documenterSweepConversationId(
  projectId: string,
  date: string,
): string {
  return cronConversationId(
    "documenterSweepConversationId",
    "documenter",
    date,
    projectId,
  );
}

/** Daily janitor survey thread, scoped by project and calendar date. */
export function janitorConversationId(projectId: string, date: string): string {
  return cronConversationId("janitorConversationId", "janitor", date, projectId);
}

/** Daily indexer cron thread, scoped by project and calendar date. */
export function indexerConversationId(projectId: string, date: string): string {
  return cronConversationId("indexerConversationId", "indexer", date, projectId);
}

/**
 * One operator thread per human conversation. The human picks the id when
 * starting a conversation, so the same id always maps to the same session and a
 * second prompt reuses it. It becomes both a Rig session-name segment and a
 * `bot-operator-` suffix, so it must be non-empty and free of `/`, `:`, spaces,
 * and other unsafe characters.
 *
 * `assertConversationId` is exported separately because the runtime session
 * module derives the id from a mentioning MR (`mentionConversationKey`) and must
 * validate the same way before it names a session.
 */
export function operatorConversationId(conversationId: string): string {
  return `bot-operator-${assertConversationId(conversationId)}`;
}

/** Shared guard for `operatorConversationId` and the MR-derived mention key. */
export function assertConversationId(id: string): string {
  const trimmed = (id || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) {
    throw new Error(
      `operatorConversationId: id must be non-empty and match [A-Za-z0-9._-] (got "${trimmed}")`,
    );
  }
  return trimmed;
}

/** Prefix of the Rig session name that carries an operator conversation. */
export const OPERATOR_SESSION_PREFIX = "agency-operator-";

/**
 * The inverse of the session-name half of `operatorConversationId`: the `<id>`
 * in the Rig session `agency-operator-<id>`.
 *
 * A subscription row stores the conversation id (`bot-operator-<id>`) and the
 * relay prompts by it, while the tool only has the session name in its env, so
 * this is the join between the two. It lives here, beside the forward mapping,
 * so the two spellings cannot drift. It validates through the same
 * `assertConversationId` guard, so a bad id throws rather than being stored.
 */
export function conversationIdFromSession(sessionName: string): string {
  const name = (sessionName || "").trim();
  const id = name.startsWith(OPERATOR_SESSION_PREFIX)
    ? name.slice(OPERATOR_SESSION_PREFIX.length)
    : "";
  if (!id) {
    throw new Error(
      `conversationIdFromSession: "${sessionName}" is not an operator session (${OPERATOR_SESSION_PREFIX}<id>)`,
    );
  }
  return operatorConversationId(id);
}
