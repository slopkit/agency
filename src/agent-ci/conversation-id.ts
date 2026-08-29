/**
 * Stable Flue conversation id: one thread per GitLab MR (global id) + role.
 * History is kept across CI runs; do not include job id or project id.
 */
export function flueConversationId(opts: {
  mrId: number;
  role: string;
  mode?: string;
}): string {
  if (!Number.isFinite(opts.mrId) || opts.mrId <= 0) {
    throw new Error(`flueConversationId: mrId must be a positive GitLab MR id (got ${opts.mrId})`);
  }
  const base = `kit-mr-${opts.mrId}-${opts.role}`;
  return opts.mode === "split" ? `${base}-split` : base;
}
