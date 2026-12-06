/**
 * What a wake tells an agent: the four MR lines, the note lines, the three
 * conversation mention prompts, and the payload a trigger carries.
 *
 * Pure formatting — a work item in, lines or a payload out. It reads no env, no
 * clock, no runtime client and no observability, so a wording change is this
 * file and the cases beside it, and a session-lifecycle edit cannot collide with
 * it. The dispatcher keeps every decision and takes the text from here.
 */
import { flueConversationId } from "../src/agent-ci/conversation-id.ts";
import type { AgentWork } from "../src/relay/types.ts";
import { wakeMarker } from "../src/relay/wake-delivery.ts";

/**
 * The four MR lines every long-lived session's prompt carries.
 *
 * One home, because the steward/operator mention prompts and an MR role's
 * mention prompt both show a person the same block; a second copy is how the
 * two vocabularies drift.
 */
export function mrHeadLines(mr: {
  projectPath?: string;
  mrTitle?: string;
  mrUrl?: string;
  author?: string;
}): string[] {
  return [
    "Project: " + (mr.projectPath ?? "(unknown)"),
    "MR title: " + (mr.mrTitle ?? "(unknown)"),
    "MR URL: " + (mr.mrUrl ?? "(unknown)"),
    "Author: " + (mr.author ?? "unknown"),
  ];
}

/** The note half: who said what, and the message when the wake came from one. */
export function noteContextLines(work: AgentWork): string[] {
  return [
    "Note id: " + (work.noteId ?? "unknown"),
    "Note: " + (work.noteBody ?? work.message),
  ];
}

/**
 * Shared MR/note lines for a long-lived session prompt. These sessions keep the
 * `initialData` of their create, so a later mention must carry its MR context in
 * the prompt itself.
 */
function mentionContextLines(work: AgentWork): string[] {
  return [...mrHeadLines(work), ...noteContextLines(work)];
}

/**
 * The MR block an operator prompt carries: a mention on a live conversation,
 * and a relay start that picked an MR. It lives once so the two cannot drift.
 */
export function operatorMrContextLines(input: {
  projectPath?: string;
  mrIid: number;
  mrId?: number;
  mrTitle?: string;
  mrUrl?: string;
  author?: string;
}): string[] {
  const project = input.projectPath ?? "(unknown)";
  const id = input.mrId != null ? ` (id ${input.mrId})` : "";
  return [
    ...mrHeadLines(input),
    `Reply on MR !${input.mrIid}${id} via ` +
    `\`glab mr note -R ${project} ${input.mrIid}\` (the checkout is not this ` +
    "project, so -R is required).",
  ];
}

/**
 * Flue only applies `initialData` at create time. A reused day session keeps
 * the daily event, so a mention prompt must carry the MR context itself.
 */
export function stewardMentionPrompt(
  work: AgentWork,
  prompt: string,
): string {
  const mentionProject = work.projectPath ?? "(unknown)";
  const context = [
    "Steward mention override: ignore the daily review mode and act on this MR mention.",
    `Reply on MR !${work.mrIid} (id ${work.mrId}) via \`glab mr note -R ${mentionProject} ${work.mrIid}\` (the checkout is slopkit/agency, so -R is required).`,
    ...mentionContextLines(work),
  ];
  return `${context.join("\n")}\n\n${prompt}`;
}

/**
 * The indexer's mention is a correction to a page, and the session is scoped to
 * the conversation rather than the merge request: the MR is context, the page is
 * the work. The reply goes through `glab` because the role has no `mr_comment`.
 */
export function indexerMentionPrompt(
  work: AgentWork,
  prompt: string,
): string {
  const projectPath = work.projectPath ?? "(unknown)";
  const context = [
    "Indexer mention: a human corrected this project's knowledge base.",
    "Check the claim against this project's code, then fix the page or defend what it says with evidence. Do not change this MR's status and do not merge it.",
    `Reply on MR !${work.mrIid} (id ${work.mrId}) via \`glab mr note -R ${projectPath} ${work.mrIid}\`.`,
    ...mentionContextLines(work),
  ];
  return `${context.join("\n")}\n\n${prompt}`;
}

/**
 * The operator session is long-lived and conversation-scoped, so a mention
 * cannot rely on its original `initialData`: the prompt carries this MR's
 * context. The checkout is one chat-stack scratch clone, not this MR's project.
 */
export function operatorMentionPrompt(
  work: AgentWork,
  prompt: string,
): string {
  const context = [
    "Operator mention: a human mentioned @bot-operator on this MR.",
    "You are one conversation-scoped session with a single slopkit/chat-stack checkout — the MR below is not your clone, and this conversation may already be mid-work on another project. Do not treat it as the current directory.",
    ...operatorMrContextLines({
      projectPath: work.projectPath,
      mrIid: work.mrIid,
      mrId: work.mrId,
      mrTitle: work.mrTitle,
      mrUrl: work.mrUrl,
      author: work.author,
    }),
    // Named, not sliced: the note lines follow the MR block, in the order the
    // mention carried before that block was shared with the start prompt.
    ...noteContextLines(work),
  ];
  return `${context.join("\n")}\n\n${prompt}`;
}

/** Structured context for a non-steward role — becomes the session `context`. */
function mrEvent(work: AgentWork): Record<string, unknown> {
  const namespace = work.projectPath?.includes("/")
    ? work.projectPath.slice(0, work.projectPath.lastIndexOf("/"))
    : undefined;
  return {
    conversationId: flueConversationId({
      mrId: work.mrId,
      role: work.role,
      mode: work.mode,
    }),
    projectId: work.projectId,
    mrIid: work.mrIid,
    mrId: work.mrId,
    role: work.role,
    mode: work.mode ?? "agent",
    ...(work.projectPath ? { projectPath: work.projectPath } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

/** Trigger payload: structured context plus the human-facing message bits. */
export function mrPayload(
  work: AgentWork,
  prompt: string,
): Record<string, unknown> {
  return {
    ...mrEvent(work),
    ...wakeMarker(work),
    message: prompt,
    // Always present, `null` when no comment carried this wake. The runtime
    // deep-merges the payload into the session context, so an omitted key would
    // leave a previous wake's note id in place — and a label wake would mark
    // the last mention's comment instead of the MR.
    noteId: work.noteId ?? null,
    ...(work.noteBody ? { noteBody: work.noteBody } : {}),
    ...(work.author ? { author: work.author } : {}),
    ...(work.mrTitle ? { mrTitle: work.mrTitle } : {}),
    ...(work.mrUrl ? { mrUrl: work.mrUrl } : {}),
  };
}
