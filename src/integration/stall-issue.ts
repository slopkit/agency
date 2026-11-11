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
  /**
   * MRs the label-filtered read returned this run.
   *
   * Written into the description beside the stall key, so the next run can tell
   * a clean scan from a narrow one. A clean scan means nothing stalled; a
   * narrow one means the question was not asked of enough MRs.
   */
  scanned: number;
  /**
   * MRs the label-filtered read returned, before the work-label filter.
   *
   * `scanned` is what survived the filter; this is what GitLab answered. The
   * pair is what tells a quiet night from a narrow read — a read of four MRs
   * and a scan of four is a project nobody approved, a read of two hundred and
   * a scan of three is a filter, and either can be a bug.
   *
   * Required, not optional: a default would let a future caller print `read=0`
   * as if it had read nothing.
   */
  read: number;
  /** Pages the approved-label read walked. One page is a read that touched a ceiling. */
  pages: number;
  /**
   * MRs merged in this project since the recorded scan's `at`.
   *
   * The caller owns the clock read; this module stays I/O-free. A merge removes
   * an MR from an `opened` listing without anything being wrong, so this much
   * shrink is explained and the rest is not.
   */
  mergedSince: number;
  /**
   * MRs closed (neither opened nor merged) in this project since the recorded
   * scan's `at`.
   *
   * The sibling of `mergedSince`, and it exists because closures are the far
   * more common way a backlog shrinks: a person closing twenty-three MRs took
   * the opened listing from fifteen to zero with nothing wrong at all, and a
   * guard that subtracts merges alone read that as six MRs nobody could
   * account for. A count that could not be read stays 0, which subtracts
   * nothing and keeps the guard strict.
   */
  closedSince: number;
  /**
   * MRs already merged that still carry a `status::*` label.
   *
   * Hygiene, not a stall: the work landed and nothing waits on it, but the
   * record claims a state only a human may lift and feeds the round budget. It
   * rides this issue because this is the one nightly report that looks at the
   * project, and a report of open MRs alone cannot see a label left on a closed
   * one.
   *
   * Required, not optional, for the same reason as `read`: a caller that forgot
   * it would print a clean merged section it never checked.
   */
  mergedWithStatus: readonly number[];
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

/**
 * The merged-with-status marker: the iids, ascending, comma-joined.
 *
 * Its own marker rather than a line inside the stall body, because the
 * unchanged check compares two independent facts: the stalls (the key, which
 * opens and closes the issue) and this list (hygiene, which never does). Folded
 * into one marker, a change in either would look like a change in both.
 */
export function mergedWithStatusKey(iids: readonly number[]): string {
  return [...iids].sort((a, b) => a - b).join(",");
}

/**
 * The HTML marker a description carries for a merged-with-status list,
 * closing ` -->` included.
 *
 * The terminator is part of the marker, not decoration: an empty stall key
 * makes `<!-- stalls:` a prefix of `<!-- merged-with-status:`, so a marker
 * matched without its end would let one marker answer for the other.
 */
export function mergedWithStatusMarker(iids: readonly number[]): string {
  return `<!-- merged-with-status:${mergedWithStatusKey(iids)} -->`;
}

/**
 * True when the issue already describes exactly these stalls and, when asked,
 * exactly these merged records.
 *
 * A description written before the merged marker existed has none, so it does
 * not record an empty list either: the next run writes one and says nothing,
 * which is the cost of the first run after this ships.
 */
export function issueAlreadyRecords(
  description: string | null | undefined,
  key: string,
  mergedWithStatus?: readonly number[],
): boolean {
  if (!description) return false;
  if (!description.includes(`<!-- stalls:${key} -->`)) return false;
  // Omitted means "do not compare the merged list". The sink asks that to tell
  // a comment-worthy stall change from a description-only hygiene update.
  if (mergedWithStatus === undefined) return true;
  return description.includes(mergedWithStatusMarker(mergedWithStatus));
}

/**
 * The size of the scan that wrote this description, if it recorded one.
 *
 * Reads `<!-- scanned:38 at:2026-10-29T02:03:39Z -->`. The timestamp is the
 * caller's business: it comes back as a string so the caller decides what "since
 * then" means, and this module never reads a clock.
 */
export function recordedScan(
  description: string | null | undefined,
): { scanned: number; at: string } | null {
  if (!description) return null;
  const match = /<!-- scanned:(\d+) at:(\S+) -->/.exec(description);
  if (!match) return null;
  const scanned = Number(match[1]);
  if (!Number.isFinite(scanned)) return null;
  return { scanned, at: match[2] };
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
  const mergedLines = opts.mergedWithStatus.map((iid) => `- !${iid}`);
  return [
    `<!-- stalls:${digest.key} -->`,
    mergedWithStatusMarker(opts.mergedWithStatus),
    `<!-- read:${opts.read} pages:${opts.pages} merged:${opts.mergedSince} closed:${opts.closedSince} -->`,
    `<!-- scanned:${opts.scanned} at:${opts.now} -->`,
    `Approved merge requests on \`${opts.projectPath}\` with no merge step.`,
    "",
    ...digest.lines.map((line) => `- ${line}`),
    ...(mergedLines.length > 0
      ? [
        "",
        "Merged with an open status label:",
        "",
        ...mergedLines,
      ]
      : []),
    "",
    `Since the last scan: ${opts.mergedSince} merged, ${opts.closedSince} closed.`,
    "Read: approval label, `detailedMergeStatus`, conflicts, and the latest pipeline.",
    "This issue is maintained by the scheduled `stalled-merges` job: it gains a",
    "comment when something changes, and closes when a run finds nothing.",
    mentionLine(opts.mentions),
  ].join("\n");
}

export type StallIssueResult = {
  action: "created" | "commented" | "unchanged" | "closed" | "kept-open" | "none";
  issueIid?: number;
  /** Why the issue stayed open on a clean run. Carried to the CI trace. */
  reason?: string;
};

/**
 * Keep the project's stall issue in step with this run.
 *
 * - nothing stalled, issue open, this scan covered the last recorded one →
 *   close it (nothing to report is the goal).
 * - nothing stalled, issue open, this scan read less than the last one did →
 *   keep it open and say why: a read that could not look must not report itself
 *   as a read that found nothing.
 * - nothing stalled, no issue → do nothing.
 * - stalled, no issue → create it and mention the members once.
 * - stalled, issue describes the same thing → no comment. A nightly "still
 *   broken" ping trains people to filter the issue out; a comment means
 *   something changed.
 * - stalled, changed → comment, and rewrite the description so the next run
 *   compares against the current state.
 * - stalled, same stalls, merged-with-status moved → rewrite the description,
 *   comment nothing. Hygiene is not news for the thread.
 *
 * The merged-with-status list stays out of `stallDigest`'s key on purpose: a
 * stale record is hygiene, and keeping the tracker open for it would outlive
 * the stalls the issue exists for.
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
    const last = recordedScan(existing.description);
    if (last === null) {
      // A first run closes nothing: there is no earlier read to say this one
      // saw as much. Closing the only tracker on an unverified read is the bug
      // this guard exists for.
      return {
        action: "kept-open",
        issueIid: existing.iid,
        reason: "kept open: no recorded scan; a first run closes nothing",
      };
    }
    // Known limit: the marker only moves when `bodyFor` writes a description,
    // so a tracker kept open by this guard goes on comparing against the same
    // count until stalls return. A drop is still caught — the number just
    // cannot recover on its own, and the cost of that is a tracker open too
    // long, never one closed too early.
    const floor = last.scanned - opts.mergedSince - opts.closedSince;
    if (opts.scanned >= floor) {
      // A merged MR that kept a status label must not pin a tracker open past
      // the stalls it was opened for: the close path reads the stalls alone.
      // It cannot be silently dropped either, or it stays unread until the
      // next rewrite, so the description moves with the close. On a quiet
      // night the CI trace is the only place it shows — that is the shape the
      // report asks for.
      await api.updateIssue(existing.iid, {
        description: bodyFor(opts, stallDigest(stalled)),
        state_event: "close",
      });
      return { action: "closed", issueIid: existing.iid };
    }
    // Silent on purpose: a nightly comment on a tracker nobody changed is the
    // noise this issue replaces. The CI trace carries the number.
    return {
      action: "kept-open",
      issueIid: existing.iid,
      reason:
        `kept open: scanned=${opts.scanned} < last-good ${last.scanned} - merged ${opts.mergedSince} - closed ${opts.closedSince}; treat as read failure, not a fix`,
    };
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

  if (issueAlreadyRecords(existing.description, digest.key, opts.mergedWithStatus)) {
    return { action: "unchanged", issueIid: existing.iid };
  }

  // The comment is news about the *stalls*, so a moved merged list alone does
  // not post one: the description follows it and the next run compares against
  // the new list. Zero-stall nights therefore stay trace-only, as before.
  if (issueAlreadyRecords(existing.description, digest.key)) {
    await api.updateIssue(existing.iid, { description: bodyFor(opts, digest) });
    return { action: "unchanged", issueIid: existing.iid };
  }

  await api.createIssueNote(
    existing.iid,
    [
      `Run at ${opts.now} — ${stalled.length} approved merge request(s) with no merge step (read=${opts.read} pages=${opts.pages}):`,
      "",
      ...digest.lines.map((line) => `- ${line}`),
    ].join("\n"),
  );
  // The description is the comparison key, so it moves with the comment.
  await api.updateIssue(existing.iid, { description: bodyFor(opts, digest) });
  return { action: "commented", issueIid: existing.iid };
}
