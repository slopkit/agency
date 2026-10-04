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
    const base = `kit-push-${short}-${opts.role}`;
    if (opts.mode === "document") return `${base}-document`;
    return base;
  }
  if (!Number.isFinite(opts.mrId) || opts.mrId <= 0) {
    throw new Error(`flueConversationId: mrId must be a positive GitLab MR id (got ${opts.mrId})`);
  }
  const base = `kit-mr-${opts.mrId}-${opts.role}`;
  if (opts.mode === "split") return `${base}-split`;
  if (opts.mode === "epic-split") return `${base}-epic-split`;
  if (opts.mode === "document") return `${base}-document`;
  return base;
}

/** Daily steward cron thread, scoped by calendar date. */
export function stewardConversationId(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`stewardConversationId: date must be YYYY-MM-DD (got ${date})`);
  }
  return `kit-cron-steward-${date}`;
}

/** Daily guardian cron thread, scoped by project and calendar date. */
export function guardianConversationId(projectId: string, date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`guardianConversationId: date must be YYYY-MM-DD (got ${date})`);
  }
  return `kit-cron-guardian-${projectId}-${date}`;
}
