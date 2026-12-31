/**
 * The webhook report's recovery half: a refused label edge becomes one guarded
 * re-drive through the relay's existing `/api/redrive`.
 *
 * GitLab does not retry a delivery the relay answered 5xx, and the failed-event
 * history is the only record of a wake nobody got (`!314` sat on
 * `status::ready-for-review` for 23 h after one 503). A raw resend replays the
 * old labels and can wipe a live session, so the safe action is the relay's
 * re-drive route, which re-reads the merge request before it dispatches.
 *
 * Everything here is pure: failed events and the maintenance project id in,
 * candidate entries, skip reasons and the bounded drive list out. The report
 * shell reads notes, sends the requests and prints the lines, so every rule
 * below is a unit test rather than a live query.
 */
import { roleFromLabels } from "../agents/identities.ts";
import { type AgentRole, HUMAN, STATUS } from "../gitlab/labels.ts";
import {
  hasKitOrStatusLabelChange,
  labelTitles,
  labelsFrom,
} from "../relay/gitlab-payload.ts";
import { REDRIVE_CAP } from "./stall-redrive.ts";
import { waitsOnAPerson } from "./unstarted-lanes.ts";

/** The failed event shape the report reads from GitLab's hook history. */
export type RefusedEventLike = {
  id?: number;
  created_at: string;
  request_data?: Record<string, unknown>;
};

/** What one failed event says about driving a role, or that it says nothing. */
export type RefusedVerdict =
  | { kind: "candidate"; mrIid: number; role: AgentRole; labels: string[] }
  | { kind: "skip"; mrIid: number; role: AgentRole | null; reason: string };

/**
 * The post-change labels on an MR payload.
 *
 * `changes.labels.current` is the explicit after-change list; `object_attributes`
 * and the top-level `labels` field are the fallbacks the relay also reads. An
 * empty array is a readable answer (the last label was removed); a missing list
 * is not, and the caller names that skip instead of guessing.
 */
function postChangeLabels(
  event: Record<string, unknown>,
  attrs: Record<string, unknown>,
): string[] | null {
  const changes = event.changes as
    | { labels?: { current?: unknown } }
    | undefined;
  if (Array.isArray(changes?.labels?.current)) {
    return labelTitles(changes.labels.current);
  }
  if (Array.isArray(attrs.labels)) return labelsFrom(attrs);
  if (Array.isArray(event.labels)) return labelTitles(event.labels);
  return null;
}

/**
 * Which refused delivery is worth acting on, and why one is not.
 *
 * Returns null for anything that is not a merge-request update: pipeline, note,
 * push, merge and close refusals stay counted only. An update that carries no
 * `kit::*`/`status::*` label change, names no role, or carries a person's stop
 * is a named skip. A payload whose label change cannot be read is skipped rather
 * than guessed — GitLab logs `{"oversize": true}` when it did not keep a body,
 * and that has no `object_attributes` at all.
 */
export function classifyRefusedEvent(
  requestData: Record<string, unknown> | undefined,
): RefusedVerdict | null {
  if (!requestData || typeof requestData !== "object") return null;
  if (requestData.object_kind !== "merge_request") return null;
  const attrs = requestData.object_attributes as
    | Record<string, unknown>
    | undefined;
  if (!attrs || typeof attrs !== "object") return null;
  if (String(attrs.action ?? "") !== "update") return null;
  const mrIid = Number(attrs.iid);
  if (!Number.isInteger(mrIid) || mrIid <= 0) return null;

  const changes = requestData.changes as
    | { labels?: { previous?: unknown; current?: unknown } }
    | undefined;
  const labelChange = changes?.labels;
  if (labelChange !== undefined) {
    if (
      !Array.isArray(labelChange?.previous) ||
      !Array.isArray(labelChange?.current)
    ) {
      return {
        kind: "skip",
        mrIid,
        role: null,
        reason: "label change unreadable",
      };
    }
  }
  const labels = postChangeLabels(requestData, attrs);
  if (labels === null) {
    return { kind: "skip", mrIid, role: null, reason: "labels unreadable" };
  }
  if (!hasKitOrStatusLabelChange(requestData)) {
    return {
      kind: "skip",
      mrIid,
      role: null,
      reason: "no kit/status label change",
    };
  }
  const role = roleFromLabels(labels);
  if (waitsOnAPerson(labels)) {
    return {
      kind: "skip",
      mrIid,
      role,
      reason: labels.includes(HUMAN.question) ? HUMAN.question : STATUS.blocked,
    };
  }
  if (role === null) {
    return { kind: "skip", mrIid, role: null, reason: "no role" };
  }
  return { kind: "candidate", mrIid, role, labels };
}

/** One failed delivery as the report carries it from the read to the decision. */
export type RefusedEntry = {
  /** Numeric project id as a string, the relay's session-name segment. */
  projectId: string;
  /** `group/project`, what the trace names. */
  project: string;
  hookId: number;
  /** GitLab's failed-event id, or null when the host did not send one. */
  eventId: number | null;
  eventAt: string;
  mrIid: number;
  role: AgentRole | null;
  /** Set when the event is named as a skip rather than a drive candidate. */
  skipReason?: string;
};

/** The entry one failed event yields, or null when it is not a candidate shape. */
export function refusedEntry(input: {
  projectId: string;
  project: string;
  hookId: number;
  event: RefusedEventLike;
}): RefusedEntry | null {
  const verdict = classifyRefusedEvent(input.event.request_data);
  if (!verdict) return null;
  return {
    projectId: input.projectId,
    project: input.project,
    hookId: input.hookId,
    eventId: typeof input.event.id === "number" ? input.event.id : null,
    eventAt: input.event.created_at,
    mrIid: verdict.mrIid,
    role: verdict.role,
    ...(verdict.kind === "skip" ? { skipReason: verdict.reason } : {}),
  };
}

/** A candidate after dedupe, maintenance exclusion and the night's cap. */
export type PlannedRefusedEntry = RefusedEntry & {
  disposition: "skip" | "drive" | "deferred";
  /** The skip or deferral reason; absent for a drive. */
  reason?: string;
};

export type RefusedPlan = {
  /** Every entry in newest-first order, with what the run will do with it. */
  entries: PlannedRefusedEntry[];
  /** The entries to drive, at most `cap`, newest first. */
  drives: PlannedRefusedEntry[];
  cap: number;
};

function eventTime(entry: RefusedEntry): number {
  const time = Date.parse(entry.eventAt);
  return Number.isFinite(time) ? time : 0;
}

/** Newest refused event first, then a fixed order so a trace is repeatable. */
function newestFirst(a: RefusedEntry, b: RefusedEntry): number {
  return eventTime(b) - eventTime(a) ||
    (b.eventId ?? 0) - (a.eventId ?? 0) ||
    Number(a.projectId) - Number(b.projectId) ||
    a.mrIid - b.mrIid ||
    (a.role ?? "").localeCompare(b.role ?? "") ||
    (a.skipReason ?? "").localeCompare(b.skipReason ?? "");
}

/**
 * One key per project, merge request and role, whether the event is a candidate
 * or a skip: the newest event decides for the older ones. An event that names no
 * role decides for none, so its skip reason keeps it apart.
 */
function entryKey(entry: RefusedEntry): string {
  const base = `${entry.projectId}:${entry.mrIid}`;
  return entry.role === null
    ? `${base}:-:skip:${entry.skipReason ?? ""}`
    : `${base}:${entry.role}`;
}

/**
 * What tonight does with each refused event.
 *
 * - entries are deduplicated by project, merge request and role, newest event
 *   first, so two refusals for one edge produce one drive and the trace names
 *   the newer event;
 * - the maintenance project's own entries are named as left to `stalled-merges`
 *   and never driven;
 * - at most `cap` candidates are driven, newest first; the rest are deferred
 *   rather than dropped. Named skips do not spend a slot.
 */
export function planRefusedRedrives(input: {
  entries: readonly RefusedEntry[];
  maintenanceProjectId: string | null;
  cap?: number;
}): RefusedPlan {
  const cap = input.cap ?? REDRIVE_CAP;
  const sorted = [...input.entries].sort(newestFirst);
  const seen = new Set<string>();
  const unique: RefusedEntry[] = [];
  for (const entry of sorted) {
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  const entries: PlannedRefusedEntry[] = [];
  const drives: PlannedRefusedEntry[] = [];
  for (const entry of unique) {
    const skipReason = entry.skipReason ??
      (input.maintenanceProjectId !== null &&
          entry.projectId === input.maintenanceProjectId
        ? "left to stalled-merges"
        : undefined);
    if (skipReason !== undefined) {
      entries.push({ ...entry, disposition: "skip", reason: skipReason });
      continue;
    }
    if (drives.length < cap) {
      const driven: PlannedRefusedEntry = { ...entry, disposition: "drive" };
      entries.push(driven);
      drives.push(driven);
      continue;
    }
    entries.push({
      ...entry,
      disposition: "deferred",
      reason: `cap of ${cap} reached`,
    });
  }
  return { entries, drives, cap };
}

/** The common prefix of every candidate outcome line. */
export function refusedLinePrefix(entry: RefusedEntry): string {
  const event = entry.eventId !== null ? String(entry.eventId) : entry.eventAt;
  return `webhook-redrive: ${entry.project} mr=!${entry.mrIid}` +
    ` role=${entry.role ?? "-"} event=${event}`;
}

/**
 * One relay reason as a single trace-safe line.
 *
 * A relay answer may wrap its text or carry newlines, and a newline in a trace
 * could forge a second line; the webhook token that earned the answer is
 * scrubbed too, so a reason that echoes the request cannot leak the secret into
 * the job log.
 */
export function foldOutcomeReason(reason: string, secret = ""): string {
  const folded = reason.replace(/\s+/g, " ").trim();
  const clean = secret ? folded.replaceAll(secret, "[redacted]") : folded;
  return clean.length > 200 ? `${clean.slice(0, 197)}...` : clean;
}
