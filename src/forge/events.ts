/**
 * What a forge webhook says, in words that are not the host's. A forge adapter
 * parses its own payloads into one of these; the relay reads only these.
 *
 * Every field is one the relay already read from GitLab's payloads, so this is
 * the relay's needs written down, not a model of either host's events.
 */
import type { ChangeState } from "./types.ts";

/** The repository an event came from. */
export type EventRepo = {
  /** The host's id for it (GitLab project id, GitHub repository id). */
  id: string;
  /** The default branch the payload named; absent when it named none. */
  defaultBranch?: string;
  /** `group/project`, `owner/repo`. */
  path?: string;
  /** The path's owner part: group or namespace, organisation or user. */
  namespace?: string;
};

export type EventActor = { id?: number | string; username?: string };

/** The change an event is about, as the payload described it. */
export type EventChange = {
  number: number;
  /** Host-wide id; 0 when the payload carried none. */
  id: number;
  title: string;
  /** The forge state; "" when the payload carried none. */
  state: ChangeState | "";
  labels: string[];
  url?: string;
  targetBranch?: string;
  /** The branch the change merges from. */
  sourceBranch?: string;
  /** Present when the payload said when it merged. */
  mergedAt?: string | null;
  author?: EventActor;
};

type Base = {
  /** The host's own name for the event kind, for logs (`object_kind`). */
  hostKind: string;
  repo: EventRepo | null;
  actor?: EventActor;
};

export type PushEvent = Base & {
  kind: "push";
  ref: string;
  /** The pushed branch's new head; null for a tag, a deletion or no head. */
  sha: string | null;
  /** The branch's head before the push; null when unknown or new. */
  previousSha: string | null;
  /** The push deleted the branch. */
  deleted: boolean;
};

export type ChangeEvent = Base & {
  kind: "change";
  /** `open`, `reopen`, `close`, `merge`, `update`, or another host word. */
  action: string;
  change: EventChange;
  /** Labels this event added and removed; empty when it changed none. */
  labelDelta: { added: string[]; removed: string[] };
};

export type NoteEvent = Base & {
  kind: "note";
  note: { id?: number; body: string; system: boolean };
  /** The change the note is on, when it is on one. */
  change?: EventChange;
  /** The issue the note is on, when it is on one. */
  issueNumber?: number;
  /**
   * Whether the note's author may write to the repository, when the payload
   * says (GitHub's `author_association`). A summon from someone who cannot is
   * not acted on: on a public repository anyone can comment.
   */
  authorCanWrite?: boolean;
};

export type CiEvent = Base & {
  kind: "ci";
  runId: number;
  status: string;
  ref: string;
  url: string;
  /** The change this run belongs to, when it belongs to one. */
  changeNumber: number | null;
  /** The change's author, when the payload carried the change. */
  changeAuthor?: EventActor;
};

export type IssueEvent = Base & {
  kind: "issue";
  action: string;
  number: number;
};

export type OtherEvent = Base & { kind: "other" };

export type ForgeEvent =
  | PushEvent
  | ChangeEvent
  | NoteEvent
  | CiEvent
  | IssueEvent
  | OtherEvent;
