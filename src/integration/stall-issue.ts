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
 * It answers two questions, and one ledger carries both because a project wants
 * one tracker: approved merge requests nobody merges, and work merge requests
 * whose status label names a role that never ran. Each has its own marker and
 * its own section, so a change in one is not read as a change in the other. The
 * nightly re-drive's own ledger rides beside them the same way: what was tried
 * for a waiting period, and what the answer was.
 *
 * Split in two on purpose: the digests are the comparison keys (pure, no I/O),
 * and `syncStallIssue` is the thin GitLab sequence around them.
 */
import { isAgentUsername } from "../agents/identities.ts";
import type { StalledMerge } from "./approved-merge-latency.ts";
import {
  attemptLines,
  attemptsMarker,
  type RedriveAttempt,
} from "./stall-redrive.ts";
import type { UnstartedLane } from "./unstarted-lanes.ts";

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

/** One merge request counted by an event inside the window, with when it happened. */
export type CountedEvent = { iid: number; at: string };

/**
 * What one nightly count was read from, and whether the read could be complete.
 *
 * `events` is both the number and the names a reader checks it against: the
 * tracker used to print a number nobody could enumerate, and a count nobody can
 * check is what a description rewrite turned into a false story. `bounded` says
 * the walk stopped at its page budget, so the number is a lower bound — printed
 * with a `+` and subtracted as the number it is, which can only raise the floor
 * and keep the tracker open. `unreadable` says the read failed: it subtracts
 * nothing and prints `?`, because "could not tell" and "none merged" are the
 * two answers a reader must be able to tell apart.
 */
export type CountedEvents = {
  events: readonly CountedEvent[];
  bounded: boolean;
  unreadable: boolean;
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
   * MRs merged inside the window, counted by merge time.
   *
   * The caller owns the clock read; this module stays I/O-free. A merge removes
   * an MR from an `opened` listing without anything being wrong, so this much
   * shrink is explained and the rest is not. Keyed on `merged_at`, not on the
   * record's `updated_at`: a description rewrite moves `updated_at`, and
   * counting that as a merge both lies in the description and widens this
   * guard by exactly the window it must not widen.
   */
  merged: CountedEvents;
  /**
   * MRs closed inside the window, counted by close time.
   *
   * The sibling of `merged`, and it exists because closures are the far more
   * common way a backlog shrinks: a person closing twenty-three MRs took the
   * opened listing from fifteen to zero with nothing wrong at all, and a guard
   * that subtracts merges alone read that as six MRs nobody could account for.
   * A count that could not be read stays empty, which subtracts nothing and
   * keeps the guard strict.
   */
  closed: CountedEvents;
  /**
   * Work merge requests whose status role never ran this run.
   *
   * The report's second question. It rides this issue because one project wants
   * one tracker and one comment per change; it keeps its own marker, so a night
   * where only this moved is still news but not the same news as a stall.
   *
   * Required, not optional, for the same reason as `read`: a caller that forgot
   * it would print a clean lane section it never checked, and the close path
   * would shut a tracker on an answer nobody looked for.
   */
  lanes: readonly UnstartedLane[];
  /**
   * Lane candidates whose label-event or note read failed, or whose status has
   * no recorded `add`.
   *
   * A partial pass is not a clean night: these are merge requests the report
   * could not judge, so an open tracker stays open rather than closing on a
   * question it did not finish asking.
   */
  laneUnjudged: number;
  /**
   * The nightly re-drive's ledger: one line per waiting period it decided on.
   *
   * Its own marker beside the lane list, so a night that only re-drove (or only
   * escalated) is a description write and never a comment: the finding set did
   * not change, and a comment means news.
   *
   * Required, not optional, for the same reason as `read`: a caller that forgot
   * it would rewrite a description with every attempt erased, and the next night
   * would drive keys it had already escalated.
   */
  attempts: readonly RedriveAttempt[];
  /**
   * Why the night could not act, when the relay's URL or token was missing.
   *
   * A report that silently stopped acting would look exactly like a quiet
   * night, so the reason is filed beside the findings and not only in the trace.
   */
  redriveCannotAct?: string;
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
 * The lines a human reads for the second question, and its comparison key.
 *
 * Its own digest rather than a line inside the stall key, for the same reason
 * the merged list has one: the stalls open and close the issue and the lanes
 * are a separate fact, so folding them together would make a change in either
 * read as a change in both.
 */
export function laneDigest(lanes: readonly UnstartedLane[]): {
  lines: string[];
  key: string;
} {
  const lines = lanes.map((lane) =>
    `!${lane.iid} \`${lane.statusLabel}\` ${lane.role} ${lane.ageHours}h`
  );
  const key = lanes
    .map((l) => `${l.iid}:${l.statusLabel}:${l.role}:${l.ageHours}`)
    .join(" | ");
  return { lines, key };
}

/** The prefix every description carrying a lane list starts its marker with. */
const LANES_MARKER_PREFIX = "<!-- lanes:";

/** The HTML marker a description carries for the lane list, terminator included. */
export function lanesMarker(lanes: readonly UnstartedLane[]): string {
  return `${LANES_MARKER_PREFIX}${laneDigest(lanes).key} -->`;
}

/**
 * How many counted merge requests one line names before it says how many more.
 *
 * The number is printed beside the names, so the tally stays checkable without
 * them — and a night that counted a thousand events would otherwise write a
 * thousand trace lines and a marker tens of kilobytes long.
 */
export const NAMED_COUNT_LIMIT = 20;

/** The events a line names, and how many it leaves to the count. */
export function namedEvents(count: CountedEvents): {
  named: readonly CountedEvent[];
  hidden: number;
} {
  return {
    named: count.events.slice(0, NAMED_COUNT_LIMIT),
    hidden: Math.max(0, count.events.length - NAMED_COUNT_LIMIT),
  };
}

/**
 * How a count prints: `4`, `4+` when its read stopped at the page budget, `?`
 * when it could not be read at all.
 *
 * One spelling for the trace and the description, so a reader who sees a bound
 * in one place sees the same bound in the other, and a failed read never prints
 * the zero it subtracts — that zero would read as a quiet night.
 */
export function countedText(count: CountedEvents): string {
  if (count.unreadable) return "?";
  return `${count.events.length}${count.bounded ? "+" : ""}`;
}

/**
 * The merge requests behind the two counts: one key, one marker.
 *
 * They are one fact — what left the open listing inside the window — so they
 * get one marker, and a change in either rewrites the description without
 * commenting on the thread, the way the merged-with-status list does.
 */
function countedKey(merged: CountedEvents, closed: CountedEvents): string {
  return [
    ...keyEntries("merged", merged),
    ...keyEntries("closed", closed),
  ].join(" | ");
}

/**
 * One count's entries, capped: the ones it names, then how many it did not.
 *
 * The total stays in the key as `<kind>:<n>-more`, so two nights whose first
 * twenty events match and whose tails differ still compare as different.
 */
function keyEntries(
  kind: "merged" | "closed",
  count: CountedEvents,
): string[] {
  const { named, hidden } = namedEvents(count);
  const entries = named.map((e) => `${kind}:${e.iid}@${e.at}`);
  return hidden > 0 ? [...entries, `${kind}:${hidden}-more`] : entries;
}

/** The HTML marker a description carries for the two counts, terminator included. */
export function countedMarker(
  merged: CountedEvents,
  closed: CountedEvents,
): string {
  return `<!-- counted:${countedKey(merged, closed)} -->`;
}

/**
 * One sentence naming the merge requests a count stands for, or nothing.
 *
 * The number alone is what a reader could not check; this is the list they
 * check it against, inside the issue rather than behind an API call.
 */
function countedLine(label: string, count: CountedEvents): string | null {
  if (count.events.length === 0) return null;
  const { named, hidden } = namedEvents(count);
  const listed = named.map((e) => `!${e.iid} at ${e.at}`).join(", ");
  return `${label}: ${listed}${hidden > 0 ? `, and ${hidden} more` : ""}` +
    (count.bounded ? " (a lower bound: the read stopped at its page budget)" : "") +
    ".";
}

/**
 * True when the issue already describes exactly these stalls and, when asked,
 * exactly these merged records and this lane list.
 *
 * A description written before the merged, lane or attempts marker existed has
 * none, so it does not record an empty list either: the next run writes one and
 * says nothing, which is the cost of the first run after each ships.
 */
export function issueAlreadyRecords(
  description: string | null | undefined,
  key: string,
  mergedWithStatus?: readonly number[],
  lanes?: readonly UnstartedLane[],
  attempts?: readonly RedriveAttempt[],
): boolean {
  if (!description) return false;
  if (!description.includes(`<!-- stalls:${key} -->`)) return false;
  // Omitted means "do not compare". The sink asks that to tell a
  // comment-worthy change from a description-only update.
  if (mergedWithStatus === undefined) return true;
  if (!description.includes(mergedWithStatusMarker(mergedWithStatus))) {
    return false;
  }
  if (lanes === undefined) return true;
  if (!description.includes(lanesMarker(lanes))) return false;
  if (attempts === undefined) return true;
  return description.includes(attemptsMarker(attempts));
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
 * - agent identities (`bot-*`, see `isAgentUsername`) — the planner's plan
 *   filters them and its note to the human said so. They are woken by
 *   MR labels and comments, not by an issue mention: `relay/server.ts` maps
 *   issue events to sync only, so a `@bot-developer` here starts nothing and
 *   only pushes the human's name further along the line;
 * - `kit-relay`, the webhook bot, which is not an agent identity at all.
 *
 * What is left is who the issue is addressed to.
 */
export function isMentionable(username: string): boolean {
  if (/^(?:group|project)_\d+_bot_/.test(username)) return false;
  return !isAgentUsername(username) && username !== "kit-relay";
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
  const lanes = laneDigest(opts.lanes);
  const attempts = attemptLines(opts.attempts);
  const mergeSentence = countedLine("Merged inside the window", opts.merged);
  const closeSentence = countedLine("Closed inside the window", opts.closed);
  return [
    `<!-- stalls:${digest.key} -->`,
    lanesMarker(opts.lanes),
    attemptsMarker(opts.attempts),
    mergedWithStatusMarker(opts.mergedWithStatus),
    countedMarker(opts.merged, opts.closed),
    `<!-- read:${opts.read} pages:${opts.pages} merged:${countedText(opts.merged)} closed:${countedText(opts.closed)} -->`,
    `<!-- scanned:${opts.scanned} at:${opts.now} -->`,
    `Merge requests on \`${opts.projectPath}\` that nobody is moving: approved with`,
    "no merge step, or sitting on a status whose role never ran.",
    "",
    ...digest.lines.map((line) => `- ${line}`),
    ...(lanes.lines.length > 0
      ? [
        "",
        "Waiting on a role that never ran:",
        "",
        ...lanes.lines.map((line) => `- ${line}`),
      ]
      : []),
    ...(attempts.length > 0
      ? [
        "",
        "Nightly re-drive:",
        "",
        ...attempts.map((line) => `- ${line}`),
      ]
      : []),
    ...(opts.redriveCannotAct
      ? [
        "",
        `Nightly re-drive: cannot act (${opts.redriveCannotAct}).`,
      ]
      : []),
    ...(mergedLines.length > 0
      ? [
        "",
        "Merged with an open status label:",
        "",
        ...mergedLines,
      ]
      : []),
    "",
    `Since the last scan: ${countedText(opts.merged)} merged, ${countedText(opts.closed)} closed.`,
    ...(mergeSentence ? [mergeSentence] : []),
    ...(closeSentence ? [closeSentence] : []),
    "Read: approval label, `detailedMergeStatus`, conflicts, the latest pipeline,",
    "and every open work merge request's status label, label events and notes.",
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
 * Clean means both questions came back empty. With either having findings the
 * tracker opens or stays open; with neither, and no lane candidate left
 * unjudged, it closes.
 *
 * - nothing stalled and no lane finding, issue open, this scan covered the last
 *   recorded one → close it (nothing to report is the goal).
 * - the same, but a lane candidate could not be read → keep it open and say
 *   why: a partial pass must not report itself as a clean night.
 * - nothing to report, issue open, this scan read less than the last one did →
 *   keep it open and say why, for the same reason.
 * - nothing to report and the window holds more merge and close events than the
 *   last scan read → keep it open and say the arithmetic contradicts it: those
 *   numbers cannot describe one project, so at least one read is broken.
 * - nothing to report, no issue → do nothing.
 * - anything to report, no issue → create it and mention the members once.
 * - the issue describes the same thing → no comment. A nightly "still broken"
 *   ping trains people to filter the issue out; a comment means something
 *   changed.
 * - stalls or lanes changed → comment, and rewrite the description so the next
 *   run compares against the current state.
 * - only the merged-with-status list or the counted merge requests moved, or
 *   the description predates a marker → rewrite the description, comment
 *   nothing. Neither is news for the thread, and a marker this run just
 *   introduced is not either.
 *
 * The merged-with-status list, the counted events, the lane list and the
 * re-drive ledger stay out of `stallDigest`'s key on purpose: they are separate
 * facts, and their markers are compared separately so a change in one cannot be
 * read as a change in the other. The re-drive ledger moves every night by design
 * (the night it records is tonight), so comparing it in the description's own
 * rewrite is what keeps it out of the thread.
 */
export async function syncStallIssue(
  api: StallIssueApi,
  opts: StallIssueOpts,
  stalled: readonly StalledMerge[],
): Promise<StallIssueResult> {
  const open = await api.listOpenIssues();
  const existing = open[0];
  const nothingToReport = stalled.length === 0 && opts.lanes.length === 0;

  if (nothingToReport) {
    if (!existing) return { action: "none" };
    if (opts.laneUnjudged > 0) {
      // A merge request the report could not judge is not a merge request it
      // found nothing on. Silent: the CI trace carries the count, and a nightly
      // comment on an unchanged tracker is the noise this issue replaces.
      return {
        action: "kept-open",
        issueIid: existing.iid,
        reason:
          `kept open: ${opts.laneUnjudged} lane candidate(s) unjudged; a partial pass is not a clean night`,
      };
    }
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
    const merged = opts.merged.events.length;
    const closed = opts.closed.events.length;
    // Before the floor, because the floor it would compute here is negative and
    // no scan can fail a negative number: more merge and close events than the
    // last scan had open merge requests at all is arithmetic one project cannot
    // produce, so it is a failed read whatever the scan says. It fires on a
    // genuine burst too — the counts are project-wide and the recorded scan
    // counts only approval-labelled open merge requests — and the cost of that
    // is a tracker open one night too long, which is the safe direction.
    if (merged + closed > last.scanned) {
      return {
        action: "kept-open",
        issueIid: existing.iid,
        reason:
          `kept open: ${merged} merged + ${closed} closed since the last scan exceed its ${last.scanned} scanned merge request(s); the arithmetic contradicts the last scan, so treat it as a failed read`,
      };
    }
    const floor = last.scanned - merged - closed;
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
        `kept open: scanned=${opts.scanned} < last-good ${last.scanned} - merged ${merged} - closed ${closed}; treat as read failure, not a fix`,
    };
  }

  const digest = stallDigest(stalled);
  const lanes = laneDigest(opts.lanes);
  if (!existing) {
    const created = await api.createIssue({
      title:
        `Merge requests nobody is moving (${stalled.length + opts.lanes.length})`,
      description: bodyFor(opts, digest),
      labels: [...opts.labels],
    });
    return { action: "created", issueIid: created.iid };
  }

  const description = existing.description ?? "";
  const stallsRecorded = issueAlreadyRecords(description, digest.key);
  const lanesRecorded = description.includes(lanesMarker(opts.lanes));
  if (
    stallsRecorded &&
    lanesRecorded &&
    description.includes(attemptsMarker(opts.attempts)) &&
    description.includes(mergedWithStatusMarker(opts.mergedWithStatus)) &&
    description.includes(countedMarker(opts.merged, opts.closed))
  ) {
    return { action: "unchanged", issueIid: existing.iid };
  }

  // The comment is news about the two findings. A moved merged list alone is
  // hygiene: the description follows it and the next run compares against the
  // new state. A description written before the lane marker existed records no
  // lane state either, so the first run after this ships writes the marker
  // quietly — unless it found a lane, which nobody has been told about and so
  // is news like any other.
  const laneMarkerWritten = description.includes(LANES_MARKER_PREFIX);
  const lanesAreNews = !lanesRecorded &&
    (laneMarkerWritten || opts.lanes.length > 0);
  if (stallsRecorded && !lanesAreNews) {
    await api.updateIssue(existing.iid, { description: bodyFor(opts, digest) });
    return { action: "unchanged", issueIid: existing.iid };
  }

  await api.createIssueNote(
    existing.iid,
    [
      `Run at ${opts.now} — ${stalled.length} approved merge request(s) with no merge step; ` +
      `${opts.lanes.length} work merge request(s) with a status role that never ran ` +
      `(read=${opts.read} pages=${opts.pages}):`,
      "",
      ...digest.lines.map((line) => `- ${line}`),
      ...lanes.lines.map((line) => `- ${line}`),
    ].join("\n"),
  );
  // The description is the comparison key, so it moves with the comment.
  await api.updateIssue(existing.iid, { description: bodyFor(opts, digest) });
  return { action: "commented", issueIid: existing.iid };
}
