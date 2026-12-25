/**
 * The shapes of one merge request's context, and the one mapping from GitLab's
 * rows onto them.
 *
 * This module is the home `docs/checks.md` names for that mapping. It imports
 * nothing from the client and nothing from the preflight, because both read
 * these rows: the client projects a label event down to the tool-facing
 * `LabelEvent`, and the wake's reader answers the row with its actor. A new
 * field on a label event is therefore one edit here, not two mappings that can
 * disagree about who wrote it.
 *
 * The time order lives here too. The notes read answers newest-first and every
 * decision rule walks label events in time order, so `byCreatedAt` is the one
 * comparator both halves import; its sort direction is an argument because
 * "the latest note" and "a replay" differ only in that argument.
 */
import type { LabelEvent } from "./mr-history.ts";

/** One `resource_label_events` row, with the actor GitLab reported. */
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
  /** The branch the change lives on; the session's workdir is a clone of it. */
  sourceBranch?: string;
  /** The branch the change merges into: the review's fixed point. */
  targetBranch?: string;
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

/** What GitLab returns for one label event. */
export type GitLabLabelEventRow = {
  action: string;
  created_at: string;
  label?: { name?: string | null } | null;
  user?: { username?: string; bot?: boolean } | null;
};

/** What GitLab returns for one merge request. */
export type GitLabMrRow = {
  title?: string | null;
  labels?: string[] | null;
  description?: string | null;
  web_url?: string;
  source_branch?: string | null;
  target_branch?: string | null;
};

/** One discussion's note, as GitLab returns it. */
export type GitLabNoteRow = {
  id: number;
  body?: string | null;
  created_at: string;
  system?: boolean;
  author?: { username?: string };
  position?: GitLabNotePosition | null;
};

export type GitLabNotePosition = {
  new_path?: string | null;
  old_path?: string | null;
  new_line?: number | null;
  old_line?: number | null;
  line_range?: {
    start?: { new_line?: number | null; old_line?: number | null };
    end?: { new_line?: number | null; old_line?: number | null };
  };
};

/** What GitLab returns for one commit on a merge request. */
export type GitLabCommitRow = {
  short_id: string;
  title: string;
  authored_date: string;
  author_name: string;
};

/**
 * A copy of `items`, ordered by `createdAt`.
 *
 * Every rule over notes and label events walks in time order, and the sort
 * direction is part of the rule: a "latest note" reads newest first, a replay
 * reads oldest first. One comparator keeps both directions — and its
 * `localeCompare` comparison — the same in every rule, and each call site names
 * the direction it needs.
 */
export function byCreatedAt<T extends { createdAt: string }>(
  items: readonly T[],
  order: "oldest" | "newest",
): T[] {
  return [...items].sort((a, b) =>
    order === "newest"
      ? b.createdAt.localeCompare(a.createdAt)
      : a.createdAt.localeCompare(b.createdAt)
  );
}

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
 * The label events worth reasoning about: a named add or remove. Approval and
 * system events arrive without either, and a row without a label name is not a
 * label change.
 */
export function mapLabelEvents(
  rows: readonly GitLabLabelEventRow[],
): LabelEventWithUser[] {
  return rows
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

/**
 * The tool-facing row: the same event without its actor.
 *
 * `LabelEvent` keeps its shape, so the round budget, the stalled-merge report
 * and the documenter sweep are untouched; the actor is dropped once, here.
 */
export function toLabelEvent(row: LabelEventWithUser): LabelEvent {
  return {
    action: row.action,
    label: row.label,
    createdAt: row.createdAt,
  };
}

export function mapMrSnapshot(row: GitLabMrRow): MrSnapshot {
  return {
    title: row.title || "",
    labels: row.labels ?? [],
    description: row.description || "",
    ...(row.web_url ? { webUrl: row.web_url } : {}),
    ...(row.source_branch ? { sourceBranch: row.source_branch } : {}),
    ...(row.target_branch ? { targetBranch: row.target_branch } : {}),
  };
}

/**
 * Every note in the discussions, newest first, each carrying its diff
 * location when it is a review comment.
 */
export function mapDiscussionNotes(
  discussions: readonly { notes?: readonly GitLabNoteRow[] | null }[],
): MrNote[] {
  const notes: MrNote[] = [];
  for (const discussion of discussions) {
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

export function mapCommits(
  rows: readonly GitLabCommitRow[],
): MrCommit[] {
  return rows.map((c) => ({
    shortId: c.short_id,
    title: c.title,
    authoredDate: c.authored_date,
    authorName: c.author_name,
  }));
}
