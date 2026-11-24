import { isMachineUsername, roleFromLabels } from "../agents/identities.ts";
import { gitlabHeaders } from "../gitlab/http.ts";
import {
  isHumanLabel,
  isKitLabel,
  isStatusLabel,
  parseMrStatus,
} from "../gitlab/labels.ts";
import { withRetry } from "../gitlab/retry.ts";
import { isStartNote } from "../gitlab/start-note.ts";

/**
 * Preflight for agent runs — skip re-entry loops and build MR context
 * for the agent prompt when a run (or re-run) proceeds.
 *
 * Latch on the latest `kit-{role}` MR note, not historical `kit:agent:*` CI jobs.
 */

export type LabelEventWithUser = {
  action: "add" | "remove";
  label: string;
  createdAt: string;
  user?: { username?: string; bot?: boolean } | null;
};

export type MrSnapshot = {
  title: string;
  labels: string[];
  description: string;
  webUrl?: string;
};

export type MrNote = {
  id: number;
  body: string;
  createdAt: string;
  author?: string;
  system?: boolean;
  /** Diff location like `src/foo.ts:42` when this is a review comment. */
  location?: string;
};

export type MrCommit = {
  shortId: string;
  title: string;
  authoredDate: string;
  authorName: string;
};

export type PreflightInput = {
  role: string;
  labelEvents: LabelEventWithUser[];
  mr: MrSnapshot;
  notes: MrNote[];
  commits: MrCommit[];
  baseMessage: string;
  /**
   * The operator named this role on the MR, so the run is explicit.
   *
   * Every way the latch unlocks today is a human write or a peer handoff, and
   * the operator's writes are all bot writes. Without this flag an operator
   * mention that arrives after the role has already posted would resolve a
   * wake and then skip it — the exact case the mention exists for.
   */
  requestedByOperator?: boolean;
  /**
   * The wake carries a pipeline result, not a note or a label.
   *
   * A pipeline result is a new fact even when this role has posted since the
   * last label change — the role's own "merging once the pipeline is green" is
   * exactly what follows a pipeline wait, so the latch would swallow the very
   * result it promised to act on. The skip rule therefore does not apply. The
   * loop stays bounded by GitLab sending one webhook per status transition and
   * by the relay's consecutive-failure cap; the prompt is still the one built
   * here, with the MR snapshot, notes and commits.
   */
  pipelineResult?: boolean;
  /**
   * The nightly re-drive asked for this run, for this waiting period.
   *
   * The third way the latch unlocks, beside a human write and the operator's
   * mention: the relay sends it after the job found the role's own last note and
   * no human write since, which is exactly the case the latch exists to skip. It
   * carries the status label and its clock, so the prompt can say what the wait
   * is instead of claiming a human changed something.
   */
  redrive?: RedrivePreflight;
  now?: Date;
};

/** What the re-drive tells the preflight about the waiting period. */
export type RedrivePreflight = {
  statusLabel: string;
  /** Null when the label history could not be read this run. */
  clockAt: string | null;
};

export type PreflightDecision =
  | { skip: true; reason: string }
  | { skip: false; message: string; priorSuccessAt: string | null };

const MR_NOTES_PROMPT_MAX = 50;
const MR_DISCUSSIONS_PER_PAGE = 100;

type GitLabNotePosition = {
  new_path?: string | null;
  old_path?: string | null;
  new_line?: number | null;
  old_line?: number | null;
  line_range?: {
    start?: { new_line?: number | null; old_line?: number | null };
    end?: { new_line?: number | null; old_line?: number | null };
  };
};

function lineFromRange(
  side?: { new_line?: number | null; old_line?: number | null },
): number | undefined {
  const n = side?.new_line ?? side?.old_line;
  return n == null ? undefined : n;
}

/** `path:line` or `path:start-end` for a DiffNote position. */
export function diffNoteLocation(
  position?: GitLabNotePosition | null,
): string | undefined {
  if (!position) return undefined;
  const path = position.new_path || position.old_path;
  if (!path) return undefined;
  const rangeStart = lineFromRange(position.line_range?.start);
  const rangeEnd = lineFromRange(position.line_range?.end);
  const line = position.new_line ?? position.old_line ?? rangeStart;
  if (rangeStart != null && rangeEnd != null && rangeStart !== rangeEnd) {
    return `${path}:${rangeStart}-${rangeEnd}`;
  }
  if (line != null) return `${path}:${line}`;
  return path;
}

/**
 * A copy of `items`, ordered by `createdAt`.
 *
 * Every rule below walks notes and label events in time order, and the sort
 * direction is part of the rule: a "latest note" reads newest first, a replay
 * reads oldest first. One comparator keeps both directions — and its
 * `localeCompare` comparison — the same in every rule, and each call site
 * names the direction it needs.
 */
function byCreatedAt<T extends { createdAt: string }>(
  items: readonly T[],
  order: "oldest" | "newest",
): T[] {
  return [...items].sort((a, b) =>
    order === "newest"
      ? b.createdAt.localeCompare(a.createdAt)
      : a.createdAt.localeCompare(b.createdAt)
  );
}

export function kitRoleUsername(role: string): string {
  return `kit-${role}`;
}

export function isBotUser(
  user?: { username?: string; bot?: boolean } | null,
): boolean {
  if (!user) return false;
  return user.bot === true || isMachineUsername(user.username);
}

/**
 * Label changes that mean a human wants another agent pass.
 *
 * `human::*` is here because it records a human decision: the relay clears
 * `human::question` after a person replies (with its own bot token), and a
 * person may remove it by hand. Either one should unlock the agent.
 */
export function isAgentRelevantLabel(label: string): boolean {
  return isStatusLabel(label) || isKitLabel(label) || isHumanLabel(label);
}

/**
 * Latest non-system note from this role's kit-* identity that is not a start
 * note.
 *
 * This is the skip rule's anchor, and it has to be the newest *real* note: a
 * run that announced and then died leaves a start note behind, and anchoring on
 * it would put the anchor after the human request that run was serving — so the
 * retry a person is waiting for would be skipped. The announcement path writes
 * the marker, never the model, so this cannot be forgotten.
 */
export function lastSuccessfulAgentNote(
  notes: MrNote[],
  role: string,
): MrNote | null {
  const author = kitRoleUsername(role).toLowerCase();
  const hits = notes.filter((n) =>
    !n.system &&
    (n.body || "").trim() &&
    !isStartNote(n.body) &&
    (n.author || "").toLowerCase() === author &&
    n.createdAt
  );
  return byCreatedAt(hits, "newest")[0] ?? null;
}

export function humanLabelChangeAfter(
  events: LabelEventWithUser[],
  afterIso: string,
): LabelEventWithUser | null {
  const sorted = byCreatedAt(events, "oldest");
  for (const event of sorted) {
    if (event.createdAt <= afterIso) continue;
    if (event.action !== "add" && event.action !== "remove") continue;
    if (!isAgentRelevantLabel(event.label)) continue;
    // `human::*` is the durable record of a human decision. The relay clears
    // `human::question` with its own bot token once a person replies, so the
    // actor here is `kit-relay` even though a human said yes. A bot
    // status/kit change still does not unlock.
    if (isBotUser(event.user) && !event.label.startsWith("human::")) continue;
    return event;
  }
  return null;
}

/** Non-system note from a human after a timestamp (unlocks agent re-run). */
export function humanNoteAfter(
  notes: MrNote[],
  afterIso: string,
): MrNote | null {
  const sorted = byCreatedAt(notes, "oldest");
  for (const note of sorted) {
    if (note.system) continue;
    if (note.createdAt <= afterIso) continue;
    if (isBotUser({ username: note.author })) continue;
    if (!(note.body || "").trim()) continue;
    return note;
  }
  return null;
}

/** Replay status::* add/remove events up to `atIso` (inclusive). */
export function statusAt(
  events: LabelEventWithUser[],
  atIso: string,
): string | null {
  const sorted = byCreatedAt(events, "oldest");
  let status: string | null = null;
  for (const event of sorted) {
    if (event.createdAt > atIso) break;
    if (!isStatusLabel(event.label)) continue;
    if (event.action === "add") status = event.label;
    else if (event.action === "remove" && event.label === status) {
      status = null;
    }
  }
  return status;
}

/**
 * Another actor advanced status after this role posted, and the MR now
 * maps back to this role (tester → developer merge, reviewer changes-requested).
 * Same-status bot noise and this role's own transitions do not unlock.
 */
export function peerStatusHandoffAfter(
  events: LabelEventWithUser[],
  afterIso: string,
  role: string,
  currentLabels: string[],
): LabelEventWithUser | null {
  if (roleFromLabels(currentLabels) !== role) return null;
  const currentStatus = parseMrStatus(currentLabels);
  const previousStatus = statusAt(events, afterIso);
  if (!currentStatus || !previousStatus || currentStatus === previousStatus) {
    return null;
  }
  const self = kitRoleUsername(role).toLowerCase();
  const sorted = byCreatedAt(events, "oldest");
  for (const event of sorted) {
    if (event.createdAt <= afterIso) continue;
    if (event.action !== "add") continue;
    if (event.label !== currentStatus) continue;
    const who = (event.user?.username || "").toLowerCase();
    if (who === self) continue;
    return event;
  }
  return null;
}

export function decidePreflight(input: PreflightInput): PreflightDecision {
  const prior = lastSuccessfulAgentNote(input.notes, input.role);

  if (prior?.createdAt) {
    const humanLabel = humanLabelChangeAfter(
      input.labelEvents,
      prior.createdAt,
    );
    const humanNote = humanNoteAfter(input.notes, prior.createdAt);
    const handoff = peerStatusHandoffAfter(
      input.labelEvents,
      prior.createdAt,
      input.role,
      input.mr.labels,
    );
    if (
      !humanLabel && !humanNote && !handoff && !input.requestedByOperator &&
      !input.redrive && !input.pipelineResult
    ) {
      return {
        skip: true,
        reason:
          `kit-${input.role} already posted at ${prior.createdAt} (note #${prior.id}); no human status/kit/human label change, MR note, or peer status handoff since — skipping to avoid a loop`,
      };
    }
  }

  return {
    skip: false,
    priorSuccessAt: prior?.createdAt ?? null,
    message: buildAgentMessage({
      baseMessage: input.baseMessage,
      role: input.role,
      mr: input.mr,
      notes: input.notes,
      commits: input.commits,
      priorSuccessAt: prior?.createdAt ?? null,
      priorNoteId: prior?.id ?? null,
      labelEvents: input.labelEvents,
      requestedByOperator: input.requestedByOperator,
      pipelineResult: input.pipelineResult,
      ...(input.redrive ? { redrive: input.redrive } : {}),
    }),
  };
}

export function buildAgentMessage(args: {
  baseMessage: string;
  role: string;
  mr: MrSnapshot;
  notes: MrNote[];
  commits: MrCommit[];
  priorSuccessAt: string | null;
  priorNoteId: number | null;
  labelEvents: LabelEventWithUser[];
  /** The operator asked for this run; the re-run line must say so. */
  requestedByOperator?: boolean;
  /** A pipeline result carried this run; the re-run line must say so. */
  pipelineResult?: boolean;
  /** The nightly re-drive asked for this run; the re-run line must say so. */
  redrive?: RedrivePreflight;
}): string {
  const lines: string[] = [args.baseMessage.trim(), "", "## MR context"];
  lines.push(`- Role: ${args.role}`);
  lines.push(`- Title: ${args.mr.title}`);
  if (args.mr.webUrl) lines.push(`- URL: ${args.mr.webUrl}`);
  lines.push(
    `- Labels: ${args.mr.labels.length ? args.mr.labels.join(", ") : "(none)"}`,
  );
  if (args.priorSuccessAt) {
    lines.push(
      `- Re-run: previous @${kitRoleUsername(args.role)} note at ${args.priorSuccessAt}` +
        (args.priorNoteId ? ` (note #${args.priorNoteId})` : "") +
        `. ${rerunReason(args)} — continue from that; do not redo discovery already reflected below.`,
    );
  } else {
    lines.push("- First run for this role on this MR (no prior success).");
  }

  const desc = (args.mr.description || "").trim();
  if (desc) {
    lines.push("", "### Description (truncated)", truncate(desc, 1500));
  }

  const recentLabels = byCreatedAt(args.labelEvents, "newest").slice(0, 12);
  if (recentLabels.length) {
    lines.push("", "### Recent label events");
    for (const e of recentLabels) {
      const who = e.user?.username || (isBotUser(e.user) ? "bot" : "unknown");
      lines.push(
        `- ${e.createdAt} ${e.action} \`${e.label}\` by ${who}${
          isBotUser(e.user) ? " (bot)" : ""
        }`,
      );
    }
  }

  // A start note is the run talking about itself, not a request to anyone. It
  // is left out of every later prompt's notes; the report that closes the same
  // run still appears.
  const userNotes = args.notes
    .filter((n) => !n.system && (n.body || "").trim() && !isStartNote(n.body))
    .slice(0, MR_NOTES_PROMPT_MAX);
  if (userNotes.length) {
    lines.push("", "### Recent MR notes");
    for (const n of userNotes) {
      const loc = n.location ? ` ${n.location}` : "";
      lines.push(
        `- ${n.createdAt} @${n.author || "unknown"}${loc}: ${
          truncate(n.body.trim(), 400)
        }`,
      );
    }
  }

  if (args.commits.length) {
    lines.push("", "### Recent commits on MR");
    for (const c of args.commits.slice(0, 8)) {
      lines.push(
        `- ${c.shortId} ${c.title} (${c.authorName}, ${c.authoredDate})`,
      );
    }
  }

  lines.push(
    "",
    "Use this context first. Only call tools when you need something not covered here or to apply changes.",
  );
  return lines.join("\n");
}

/**
 * Why this role is running again.
 *
 * The reason is a claim the agent will act on, so it has to name the thing that
 * actually happened: the human-change sentence would be false when the operator
 * asked or a pipeline result carried the wake, and would send the agent looking
 * for a change that is not there. The notes and label events in the prompt still
 * carry any change that did happen.
 */
function rerunReason(args: {
  role: string;
  requestedByOperator?: boolean;
  pipelineResult?: boolean;
  redrive?: RedrivePreflight;
}): string {
  if (args.requestedByOperator) {
    return "The operator asked for this run by mentioning " +
      `@${kitRoleUsername(args.role)} on this MR`;
  }
  if (args.pipelineResult) return "A pipeline result arrived since then";
  if (args.redrive) {
    const wait = args.redrive.clockAt
      ? `\`${args.redrive.statusLabel}\` has been set since ${args.redrive.clockAt}`
      : `\`${args.redrive.statusLabel}\` is set`;
    return `The nightly re-drive asked for this run: ${wait} and nothing moved ` +
      "since — no human change, no peer handoff";
  }
  return "A human changed status/kit labels or commented since then";
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export type GitLabFetchEnv = {
  apiUrl: string;
  token: string;
  projectId: string;
  mrIid: number;
};

async function apiJson<T>(
  env: GitLabFetchEnv,
  path: string,
): Promise<T> {
  return await withRetry(
    async () => {
      const res = await fetch(`${env.apiUrl}${path}`, {
        headers: gitlabHeaders(env.token),
      });
      if (!res.ok) {
        throw new Error(`GET ${path} → ${res.status}: ${await res.text()}`);
      }
      return await res.json() as T;
    },
    {
      attempts: 60,
      baseDelayMs: 1_000,
      maxDelayMs: 15_000,
      maxElapsedMs: 10 * 60 * 1000,
    },
  );
}

export async function fetchMrLabelEventsWithUsers(
  env: GitLabFetchEnv,
): Promise<LabelEventWithUser[]> {
  const raw = await apiJson<
    Array<{
      action: string;
      created_at: string;
      label?: { name?: string } | null;
      user?: { username?: string; bot?: boolean } | null;
    }>
  >(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}/resource_label_events?per_page=100`,
  );
  return raw
    .filter((e) =>
      e.label?.name && (e.action === "add" || e.action === "remove")
    )
    .map((e) => ({
      action: e.action as "add" | "remove",
      label: e.label!.name!,
      createdAt: e.created_at,
      user: e.user ?? null,
    }));
}

export async function fetchMrSnapshot(env: GitLabFetchEnv): Promise<MrSnapshot> {
  const mr = await apiJson<{
    title: string;
    labels?: string[];
    description?: string;
    web_url?: string;
  }>(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}`,
  );
  return {
    title: mr.title || "",
    labels: mr.labels ?? [],
    description: mr.description || "",
    webUrl: mr.web_url,
  };
}

export async function fetchMrNotes(env: GitLabFetchEnv): Promise<MrNote[]> {
  const raw = await apiJson<
    Array<{
      notes?: Array<{
        id: number;
        body: string;
        created_at: string;
        system?: boolean;
        author?: { username?: string };
        position?: GitLabNotePosition | null;
      }>;
    }>
  >(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}/discussions?per_page=${MR_DISCUSSIONS_PER_PAGE}`,
  );
  const notes: MrNote[] = [];
  for (const discussion of raw) {
    for (const n of discussion.notes ?? []) {
      notes.push({
        id: n.id,
        body: n.body || "",
        createdAt: n.created_at,
        author: n.author?.username,
        system: n.system,
        location: diffNoteLocation(n.position),
      });
    }
  }
  return byCreatedAt(notes, "newest");
}

export async function fetchMrCommits(env: GitLabFetchEnv): Promise<MrCommit[]> {
  const raw = await apiJson<
    Array<{
      short_id: string;
      title: string;
      authored_date: string;
      author_name: string;
    }>
  >(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}/commits?per_page=8`,
  );
  return raw.map((c) => ({
    shortId: c.short_id,
    title: c.title,
    authoredDate: c.authored_date,
    authorName: c.author_name,
  }));
}

export async function gatherPreflightFromGitLab(args: {
  env: GitLabFetchEnv;
  role: string;
  baseMessage: string;
  /** The operator named this role on the MR; see `PreflightInput`. */
  requestedByOperator?: boolean;
  /** A pipeline result carried this wake; see `PreflightInput`. */
  pipelineResult?: boolean;
  /** The nightly re-drive asked for this run; see `PreflightInput`. */
  redrive?: RedrivePreflight;
}): Promise<PreflightDecision> {
  const [labelEvents, mr, notes, commits] = await Promise.all([
    fetchMrLabelEventsWithUsers(args.env),
    fetchMrSnapshot(args.env),
    fetchMrNotes(args.env),
    fetchMrCommits(args.env),
  ]);
  return decidePreflight({
    role: args.role,
    labelEvents,
    mr,
    notes,
    commits,
    baseMessage: args.baseMessage,
    requestedByOperator: args.requestedByOperator,
    pipelineResult: args.pipelineResult,
    ...(args.redrive ? { redrive: args.redrive } : {}),
  });
}
