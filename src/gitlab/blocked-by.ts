/**
 * The task plan header's `blocked_by` list and the handoff decision over it.
 *
 * The frontmatter reader is flat-key and turns a YAML block list into an empty
 * string, so this parser reads the raw header lines: a key whose value is empty
 * means no blockers, and a key that is present with any other shape is
 * unparseable rather than silently empty.
 */
import { markedRole } from "../forge/note-role.ts";
import { isAgentRole } from "../roles.ts";
import {
  rawFrontmatterEntries,
  removeFrontmatterKey,
  setFrontmatterKey,
} from "../sync/frontmatter.ts";

export const BLOCKED_BY_KEY = "blocked_by";

export type BlockedBy =
  | { kind: "none" }
  | { kind: "list"; mrIids: number[] }
  | { kind: "unparseable"; detail: string };

/** The state read for one blocking merge request. */
export type BlockerState = "merged" | "open" | "closed" | "unreadable";

export type BlockerReading = { mrIid: number; state: BlockerState };

export type WaitReason = "blocked" | "unreadable-list" | "unreadable-plan";

export type WaitDescription =
  | { reason: "blocked"; blockers: BlockerReading[] }
  | { reason: "unreadable-list"; detail: string }
  | { reason: "unreadable-plan"; detail: string };

export type HandoffDecision =
  | { kind: "move" }
  | { kind: "wait"; wait: WaitDescription };

const POSITIVE_INT = /^\d+$/;

/** Read the `blocked_by` header of a plan document. */
export function parseBlockedBy(md: string): BlockedBy {
  const entries = rawFrontmatterEntries(md);
  if (!entries) return { kind: "none" };
  const matches = entries.filter((entry) => entry.key === BLOCKED_BY_KEY);
  if (matches.length === 0) return { kind: "none" };
  if (matches.length > 1) {
    return {
      kind: "unparseable",
      detail: "blocked_by is declared more than once",
    };
  }
  const entry = matches[0];
  if (entry.continuation.length > 0) {
    return {
      kind: "unparseable",
      detail: "blocked_by must be one comma-separated line; a block list or continued value is not accepted",
    };
  }
  let raw = entry.rawValue.trim();
  if (!raw) return { kind: "none" };
  const quoted = (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"));
  if (quoted) {
    raw = raw.slice(1, -1).trim();
    if (!raw) return { kind: "none" };
  } else if (
    raw.startsWith('"') || raw.startsWith("'") || raw.endsWith('"') ||
    raw.endsWith("'")
  ) {
    return {
      kind: "unparseable",
      detail: "blocked_by has an unmatched quote",
    };
  }
  const mrIids: number[] = [];
  const seen = new Set<number>();
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!POSITIVE_INT.test(token)) {
      return {
        kind: "unparseable",
        detail: "blocked_by must list positive merge request numbers separated by commas",
      };
    }
    const mrIid = Number(token);
    if (!Number.isSafeInteger(mrIid) || mrIid <= 0) {
      return {
        kind: "unparseable",
        detail: "blocked_by must list positive merge request numbers separated by commas",
      };
    }
    if (!seen.has(mrIid)) {
      seen.add(mrIid);
      mrIids.push(mrIid);
    }
  }
  if (mrIids.length === 0) return { kind: "none" };
  return { kind: "list", mrIids };
}

/** Add, replace or remove the `blocked_by` key, leaving other bytes alone. */
export function setBlockedBy(md: string, mrIids: readonly number[]): string {
  const unique = [...new Set(mrIids)];
  for (const mrIid of unique) {
    if (!Number.isSafeInteger(mrIid) || mrIid <= 0) {
      throw new Error(
        `blocked_by needs positive merge request numbers, got ${mrIid}`,
      );
    }
  }
  if (unique.length === 0) return removeFrontmatterKey(md, BLOCKED_BY_KEY);
  return setFrontmatterKey(md, BLOCKED_BY_KEY, unique.join(","));
}

/**
 * Whether the handoff moves to `status::ready` or waits at `status::draft`.
 *
 * `states` holds the state read for each blocker; a blocker without a reading
 * counts as unreadable, so a missing answer never hands a task off.
 */
export function decideBlockedHandoff(
  blocked: BlockedBy,
  states: ReadonlyMap<number, BlockerState>,
): HandoffDecision {
  if (blocked.kind === "none") return { kind: "move" };
  if (blocked.kind === "unparseable") {
    return {
      kind: "wait",
      wait: { reason: "unreadable-list", detail: blocked.detail },
    };
  }
  const blockers: BlockerReading[] = [];
  for (const mrIid of blocked.mrIids) {
    const state = states.get(mrIid) ?? "unreadable";
    if (state !== "merged") blockers.push({ mrIid, state });
  }
  if (blockers.length === 0) return { kind: "move" };
  blockers.sort((a, b) => a.mrIid - b.mrIid);
  return { kind: "wait", wait: { reason: "blocked", blockers } };
}

export function blockerStateText(state: BlockerState): string {
  switch (state) {
    case "merged":
      return "merged";
    case "open":
      return "open";
    case "closed":
      return "closed without merging";
    case "unreadable":
      return "unreadable";
  }
}

const WAIT_MARKER = /<!-- kit:blocked-by wait=([a-z0-9:=,-]+) -->/;

/**
 * The waiting comment's stable identity: the blockers that have not merged and
 * their states, in a canonical order. A changed state or set changes it, so a
 * new comment names the new states and an unchanged wait posts none.
 */
export function waitSignature(wait: WaitDescription): string {
  if (wait.reason !== "blocked") return wait.reason;
  const readings = [...wait.blockers]
    .sort((a, b) => a.mrIid - b.mrIid)
    .map((blocker) => `${blocker.mrIid}=${blocker.state}`);
  return `blocked:${readings.join(",")}`;
}

/** The visible waiting comment, with its hidden identity mark. */
export function waitingCommentMarkdown(wait: WaitDescription): string {
  const lines: string[] = [
    "**Waiting on blockers:** staying at `status::draft`.",
    "",
  ];
  if (wait.reason === "blocked") {
    lines.push(
      "This task's plan lists blockers that have not merged:",
      ...wait.blockers.map((blocker) =>
        `- !${blocker.mrIid} — ${blockerStateText(blocker.state)}`
      ),
      "",
      "The task will be handed off once its blockers merge.",
    );
  } else if (wait.reason === "unreadable-list") {
    lines.push(
      `The plan header's \`blocked_by\` list is unreadable: ${wait.detail}.`,
      "Write it as one comma-separated line of positive merge request numbers, such as `blocked_by: 442,443`.",
      "",
      "The task will be handed off once its blockers merge.",
    );
  } else {
    lines.push(
      "The task plan could not be read from the merge request's branch.",
      "Fix the plan file or the forge read; the task stays at draft until then.",
    );
  }
  lines.push("", `<!-- kit:blocked-by wait=${waitSignature(wait)} -->`);
  return lines.join("\n");
}

/**
 * The wait identity of a note posted by this check, or null.
 *
 * Only an agent's note counts: the role marker is written by the session
 * footer, so a person quoting the waiting prose cannot suppress the first
 * waiting comment. Any agent role counts, so a scaffolder or janitor refusal
 * and a planner's wait are the same comment.
 */
export function waitingSignatureOf(body: string): string | null {
  const role = markedRole(body);
  if (!role || !isAgentRole(role)) return null;
  return WAIT_MARKER.exec(body)?.[1] ?? null;
}

/** The newest waiting comment's identity, or null when there is none. */
export function newestWaitingSignature(
  notes: ReadonlyArray<{ body: string }>,
): string | null {
  for (let index = notes.length - 1; index >= 0; index--) {
    const signature = waitingSignatureOf(notes[index].body);
    if (signature) return signature;
  }
  return null;
}
