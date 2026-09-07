/**
 * Predicates and poll helper for the agency workflow integration test.
 * Keep this module free of GitLab I/O so unit tests stay local.
 */

export function kitUsername(role: string): string {
  return `kit-${role}`;
}

export type NoteLike = {
  system?: boolean;
  author?: { username?: string };
};

export function isKitAgentNote(note: NoteLike, role: string): boolean {
  if (note.system) return false;
  return note.author?.username === kitUsername(role);
}

export type CommitLike = {
  author_name?: string;
  author_email?: string;
  committer_name?: string;
  committer_email?: string;
};

export function commitFromKitRole(commit: CommitLike, role: string): boolean {
  const user = kitUsername(role).toLowerCase();
  const fields = [
    commit.author_name,
    commit.author_email,
    commit.committer_name,
    commit.committer_email,
  ];
  return fields.some((value) => (value ?? "").toLowerCase().includes(user));
}

export type MrLike = {
  iid: number;
  labels: string[];
};

export function isSplitChildMr(mr: MrLike, specIid: number): boolean {
  if (mr.iid === specIid) return false;
  return mr.labels.includes("kit::task") || mr.labels.includes("kit::epic");
}

/** Prefer a task MR over an epic when the scaffolder opened both. */
export function pickSplitChildMr<T extends MrLike>(
  mrs: T[],
  specIid: number,
): T | null {
  const children = mrs.filter((mr) => isSplitChildMr(mr, specIid));
  return (
    children.find((mr) => mr.labels.includes("kit::task")) ??
    children[0] ??
    null
  );
}

export function labelsIncludeAny(
  labels: string[],
  wanted: readonly string[],
): boolean {
  const set = new Set(labels);
  return wanted.some((label) => set.has(label));
}

export type PollUntilOpts = {
  timeoutMs: number;
  intervalMs: number;
  label: string;
  onTick?: (elapsedMs: number) => void;
  onError?: (error: unknown, elapsedMs: number) => void;
  sleep?: (ms: number) => Promise<void>;
};

export async function pollUntil<T>(
  probe: () => Promise<T | null | undefined>,
  opts: PollUntilOpts,
): Promise<T> {
  const sleep = opts.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const start = Date.now();
  let lastError: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value != null) return value;
      lastError = undefined;
    } catch (error) {
      lastError = error;
      opts.onError?.(error, Date.now() - start);
    }
    const elapsed = Date.now() - start;
    if (elapsed >= opts.timeoutMs) {
      const extra = lastError instanceof Error ? `: ${lastError.message}` : "";
      throw new Error(`${opts.label} timed out after ${opts.timeoutMs}ms${extra}`);
    }
    opts.onTick?.(elapsed);
    await sleep(opts.intervalMs);
  }
}
