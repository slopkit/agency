/**
 * Where recurring failures go when a console line is not enough.
 *
 * The scheduled report used to be a red job: a line in a trace nobody watches
 * after the tab closes. This puts the same lines in front of people instead —
 * one open issue per project, created on the first bad run and commented on
 * every run after that, so a nightly failure is a notification rather than a
 * log. The issue closes itself when a run comes back clean, so the next
 * failure starts a fresh one instead of appending to a thread about old work.
 *
 * Split in two on purpose: `stallDigest` is the comparison key (pure, no I/O),
 * and `syncStallIssue` is the thin GitLab sequence around it.
 */
import { isKitAgentUsername } from "../agents/identities.ts";
import type { StalledMerge } from "./approved-merge-latency.ts";

/** Only what the sink needs, so a unit test can drive it without a client. */
export type StallIssueApi = {
  /** Open issues carrying the marker label, newest first. */
  listOpenIssues(): Promise<
    Array<{ iid: number; description?: string | null }>
  >;
  createIssue(input: {
    title: string;
    description: string;
    labels: string[];
  }): Promise<{ iid: number }>;
  createIssueNote(issueIid: number, body: string): Promise<unknown>;
  updateIssue(issueIid: number, body: Record<string, unknown>): Promise<unknown>;
};

export type StallIssueOpts = {
  /** `group/project`, used in the title. */
  projectPath: string;
  /** ISO timestamp of this run, so a comment says when it happened. */
  now: string;
  /**
   * Who the issue mentions, as the GitLab usernames the *creating* comment
   * addresses. Taken once, at creation: a reader joining later should not be
   * pinged by a thread that already exists.
   */
  mentions: readonly string[];
  /** Labelling the issue is how the next run finds it. */
  labels: readonly string[];
};

/**
 * The lines a human reads, and the string the next run compares against.
 *
 * The reason and the age are in the comparison, so the same MR getting worse
 * (a conflict turning into a dead pipeline) or older counts as new evidence;
 * cosmetic reordering does not, because the input is already sorted oldest
 * first.
 *
 * The key is one line: it rides inside an HTML comment in the description, and
 * Markdown breaks a multi-line comment into a visible paragraph plus a broken
 * tag. Stalls are joined with ` | `, which cannot occur inside an iid, a
 * status label, a reason, or an hour count.
 */
export function stallDigest(stalled: readonly StalledMerge[]): {
  lines: string[];
  key: string;
  entries: StalledMerge[];
} {
  const lines = stalled.map((merge) =>
    `!${merge.iid} \`${merge.statusLabel}\` ${merge.reason} ${merge.ageHours}h`
  );
  const key = stalled
    .map((m) => `${m.iid}:${m.statusLabel}:${m.reason}:${m.ageHours}`)
    .join(" | ");
  return { lines, key, entries: [...stalled] };
}

/** True when the issue already describes exactly these stalls. */
export function issueAlreadyRecords(
  description: string | null | undefined,
  key: string,
): boolean {
  if (!description) return false;
  return description.includes(`<!-- stalls:${key} -->`);
}

/**
 * Whether a project member is somebody a mention means anything to.
 *
 * Three kinds of member appear in a project listing and cannot act on a ping:
 *
 * - group and project access tokens (`group_<id>_bot_<hash>`,
 *   `project_<id>_bot_<hash>`) — five of them are real members here;
 * - agent identities (`kit-*`, see `isKitAgentUsername`) — the planner's plan
 *   filters them and its note to the human said so. They are woken by
 *   MR labels and comments, not by an issue mention: `relay/server.ts` maps
 *   issue events to sync only, so a `@kit-developer` here starts nothing and
 *   only pushes the human's name further along the line;
 * - `kit-relay`, the webhook bot, which is not an agent identity at all.
 *
 * What is left is who the issue is addressed to.
 */
export function isMentionable(username: string): boolean {
  if (/^(?:group|project)_\d+_bot_/.test(username)) return false;
  return !isKitAgentUsername(username) && username !== "kit-relay";
}

function mentionLine(usernames: readonly string[]): string {
  const people = usernames.filter(isMentionable);
  if (people.length === 0) return "";
  return `\n${people.map((u) => `@${u}`).join(" ")}\n`;
}

function bodyFor(
  opts: StallIssueOpts,
  digest: ReturnType<typeof stallDigest>,
): string {
  return [
    `<!-- stalls:${digest.key} -->`,
    `Approved merge requests on \`${opts.projectPath}\` with no merge step.`,
    "",
    ...digest.lines.map((line) => `- ${line}`),
    "",
    "Read: approval label, `detailedMergeStatus`, conflicts, and the latest pipeline.",
    "This issue is maintained by the scheduled `stalled-merges` job: it gains a",
    "comment when something changes, and closes when a run finds nothing.",
    mentionLine(opts.mentions),
  ].join("\n");
}

export type StallIssueResult = {
  action: "created" | "commented" | "unchanged" | "closed" | "none";
  issueIid?: number;
};

/**
 * Keep the project's stall issue in step with this run.
 *
 * - nothing stalled, issue open → close it (nothing to report is the goal).
 * - nothing stalled, no issue → do nothing.
 * - stalled, no issue → create it and mention the members once.
 * - stalled, issue describes the same thing → no comment. A nightly "still
 *   broken" ping trains people to filter the issue out; a comment means
 *   something changed.
 * - stalled, changed → comment, and rewrite the description so the next run
 *   compares against the current state.
 */
export async function syncStallIssue(
  api: StallIssueApi,
  opts: StallIssueOpts,
  stalled: readonly StalledMerge[],
): Promise<StallIssueResult> {
  const open = await api.listOpenIssues();
  const existing = open[0];

  if (stalled.length === 0) {
    if (!existing) return { action: "none" };
    await api.updateIssue(existing.iid, { state_event: "close" });
    return { action: "closed", issueIid: existing.iid };
  }

  const digest = stallDigest(stalled);
  if (!existing) {
    const created = await api.createIssue({
      title: `Approved merge requests with no merge step (${stalled.length})`,
      description: bodyFor(opts, digest),
      labels: [...opts.labels],
    });
    return { action: "created", issueIid: created.iid };
  }

  if (issueAlreadyRecords(existing.description, digest.key)) {
    return { action: "unchanged", issueIid: existing.iid };
  }

  await api.createIssueNote(
    existing.iid,
    [
      `Run at ${opts.now} — ${stalled.length} approved merge request(s) with no merge step:`,
      "",
      ...digest.lines.map((line) => `- ${line}`),
    ].join("\n"),
  );
  // The description is the comparison key, so it moves with the comment.
  await api.updateIssue(existing.iid, { description: bodyFor(opts, digest) });
  return { action: "commented", issueIid: existing.iid };
}
