/**
 * The MR description's session index: one line per agent session that worked
 * the MR, keyed by session name, with a link to that session's runtime page.
 *
 * The relay writes it, and only the relay does. Every write merges into the
 * lines the block already holds instead of rebuilding them from the runtime's
 * live session list: the runtime wipes a session on merge, so a rebuild would
 * delete exactly the record this exists to keep. `mergeSessionLine` owns the
 * merge; this module renders the line and bounds the read-modify-write.
 */
import { mergeSessionLine } from "../tools/core/description.ts";

export type SessionIndexEntry = {
  role: string;
  sessionName: string;
  /** `RIG_RUNTIME_URL`. Absent means the line carries no link, not a guess. */
  runtimeUrl?: string;
};

/**
 * How long one wake will wait for the description read and write.
 *
 * The write sits inside a webhook request, so a slow GitLab costs the dispatch
 * this bound and nothing more; the abandoned request is not cancelled (there is
 * nothing to cancel it with), it just stops being awaited.
 */
export const SESSION_INDEX_TIMEOUT_MS = 5_000;

/** That session's runtime page, or null when no runtime URL is configured. */
export function sessionPageUrl(
  runtimeUrl: string | undefined,
  sessionName: string,
): string | null {
  const base = (runtimeUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) return null;
  return `${base}/sessions/${encodeURIComponent(sessionName)}`;
}

/**
 * One index line. The session name sits in backticks because the merge reads it
 * back: a line whose name cannot be recovered would duplicate on every dispatch
 * or rewrite a neighbour's line.
 */
export function renderSessionLine(entry: SessionIndexEntry): string {
  const url = sessionPageUrl(entry.runtimeUrl, entry.sessionName);
  const head = `${entry.role} · \`${entry.sessionName}\``;
  return url ? `- ${head} · [open session](${url})` : `- ${head}`;
}

export type SessionIndexGitlab = {
  getMergeRequest: (
    iid: number,
  ) => Promise<{ description?: string | null }>;
  updateMergeRequest: (
    iid: number,
    body: Record<string, unknown>,
  ) => Promise<unknown>;
};

export type SessionIndexResult = { changed: boolean };

async function bounded<T>(task: Promise<T>, ms: number): Promise<T> {
  // The race may abandon the task; its later failure belongs to nobody, and an
  // unobserved rejection would take the process down.
  task.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`session index write exceeded ${ms}ms`)),
          ms,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Read the MR, merge this session's line into the index, write it back only if
 * that changed something.
 *
 * Throws on a failed read or write; the caller decides how loud that is. The
 * bound covers the read and the write together, so one wake has one budget.
 */
export async function recordSessionOnMr(opts: {
  gitlab: SessionIndexGitlab;
  mrIid: number;
  entry: SessionIndexEntry;
  timeoutMs?: number;
}): Promise<SessionIndexResult> {
  const { gitlab, mrIid, entry } = opts;
  const task = (async (): Promise<SessionIndexResult> => {
    const mr = await gitlab.getMergeRequest(mrIid);
    const current = mr.description ?? "";
    const next = mergeSessionLine(current, renderSessionLine(entry));
    if (next === current) return { changed: false };
    await gitlab.updateMergeRequest(mrIid, { description: next });
    return { changed: true };
  })();
  return await bounded(task, opts.timeoutMs ?? SESSION_INDEX_TIMEOUT_MS);
}
