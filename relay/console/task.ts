/**
 * One task, as the console shows it: the conversation a human reads before
 * answering, and the facts they need to answer well.
 *
 * Notes from GitLab arrive in two kinds. Activity notes ("added 1 commit",
 * "changed the description") are the agency state machine talking, so they are
 * rendered as quiet system lines rather than as somebody's question.
 */
import {
  AGENT_IDENTITIES,
  isAgentUsername,
  isMachineUsername,
} from "../../src/agents/identities.ts";
import { markedRole } from "../../src/forge/note-role.ts";
import { isLiveStatus } from "../../src/runtime/session.ts";
import { availableActions, type TaskAction } from "./actions.ts";
import type { ChangeNote } from "../../src/forge/types.ts";
import type { LabelEvent } from "../../src/gitlab/mr-history.ts";
import { countReviewTestRounds, MAX_REVIEW_TEST_ROUNDS } from "../../src/gitlab/mr-history.ts";
import { kindOf, statusLabel, statusTone, type ConsoleSessionRef } from "./inbox.ts";
import type { TreeMr } from "./tree.ts";
import { HUMAN, isStatusLabel } from "../../src/gitlab/labels.ts";

export type ConversationEntry = {
  id: number;
  kind: "note" | "system";
  author: string;
  /** `bot-developer`, `wsosnowski`, or "" for GitLab's own activity notes. */
  username: string;
  /** Which agency role posted it, when it is one of ours. */
  role: string;
  body: string;
  at: string;
  /** True when the note came from an agent identity (username starts with kit-). */
  agent: boolean;
};

export type TaskView = {
  projectId: number;
  iid: number;
  title: string;
  url: string;
  kind: string;
  status: string;
  statusText: string;
  tone: string;
  state: string;
  rounds: number;
  roundBudget: number;
  branch: string;
  sourceBranch: string;
  targetBranch: string;
  draft: boolean;
  /** `human::question` — an agent is waiting on a person to answer. */
  question: boolean;
  session: ConsoleSessionRef | null;
  conversation: ConversationEntry[];
  counts: { notes: number; system: number; agents: number };
  /** What the person may do from this screen (`actions.ts`). */
  actions: TaskAction[];
  /** Every label but the status, which `statusText` already shows. */
  labels: string[];
};

/** `bot-developer` → `developer`; a human username stays "". */
export function roleFromUsername(username: string): string {
  return AGENT_IDENTITIES.find((identity) => identity.username === username)
    ?.role ?? "";
}

/** The console's agent-note test is the shared identity rule, re-exported for its callers. */
export { isAgentUsername };

export function conversationFrom(notes: ChangeNote[]): ConversationEntry[] {
  return notes.map((note) => {
    const username = note.author?.username ?? "";
    // One account may speak for every role; its notes name the role in a
    // marker. A person's marker is ignored, like everywhere else.
    const marked = isMachineUsername(username) ? markedRole(note.body) : null;
    return {
      id: note.id,
      kind: note.system ? "system" : "note",
      author: note.author?.name || username || "GitLab",
      username,
      role: roleFromUsername(username) || marked || "",
      body: note.body || "",
      at: note.createdAt,
      agent: isAgentUsername(username) || marked !== null,
    } satisfies ConversationEntry;
  });
}

export function buildTask(input: {
  projectId: number;
  mr: TreeMr & {
    sourceBranch: string;
    targetBranch: string;
    draft: boolean;
    labels?: string[];
  };
  notes: ChangeNote[];
  labelEvents: LabelEvent[];
  session: ConsoleSessionRef | null;
}): TaskView {
  const { mr } = input;
  const labels = mr.labels ?? [mr.status].filter(Boolean);
  const question = labels.includes(HUMAN.question);
  const { rounds } = countReviewTestRounds(input.labelEvents);
  const conversation = conversationFrom(input.notes);
  return {
    projectId: input.projectId,
    iid: mr.iid,
    title: mr.title,
    url: mr.webUrl,
    kind: kindOf(labels),
    status: mr.status,
    statusText: mr.state === "merged" ? "merged" : statusLabel(mr.status),
    tone: mr.state === "merged" ? "done" : statusTone(mr.status),
    state: mr.state,
    rounds,
    roundBudget: MAX_REVIEW_TEST_ROUNDS,
    branch: mr.sourceBranch,
    sourceBranch: mr.sourceBranch,
    targetBranch: mr.targetBranch,
    draft: mr.draft,
    question,
    session: input.session,
    conversation,
    labels: labels.filter((label) => !isStatusLabel(label)),
    actions: availableActions({
      labels,
      state: mr.state,
      hasSession: !!input.session && isLiveStatus(input.session.status),
    }),
    counts: {
      notes: conversation.filter((entry) => entry.kind === "note").length,
      system: conversation.filter((entry) => entry.kind === "system").length,
      agents: conversation.filter((entry) => entry.agent).length,
    },
  };
}

