/**
 * The job-transfer gate on `status::draft → status::ready`.
 *
 * An agent hands a task to the developer by setting `status::ready`. When the
 * task plan's header names blocking merge requests that have not merged (or
 * the list or plan cannot be read), the handoff stays at draft, one waiting
 * comment names the unmerged blockers and their states, and the tool returns a
 * hold result instead of throwing so the agent neither retries nor asks a
 * person. The operator's `setStatusAny` path skips this gate.
 */
import type { ChangeState, ChangeNote } from "../../forge/types.ts";
import { errorMessage } from "../../errors.ts";
import {
  blockerStateText,
  decideBlockedHandoff,
  newestWaitingSignature,
  parseBlockedBy,
  waitingCommentMarkdown,
  waitSignature,
  type BlockerReading,
  type BlockerState,
  type BlockedBy,
  type WaitDescription,
  type WaitReason,
} from "../../gitlab/blocked-by.ts";
import { KIT, STATUS } from "../../gitlab/labels.ts";
import { parseFrontmatter } from "../../sync/frontmatter.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { attachSessionFooter } from "./gitlab-actions.ts";
import { linksOf } from "./links.ts";

/** Where a task plan lives under the plans tree. */
const TASK_PLAN_PATH = /^\.slopkit\/plans\/tasks\/[^/]+\/plan\.md$/;

export type HeldHandoff = {
  reason: WaitReason;
  /** Each unmerged blocker and its state; empty when the list or plan was unreadable. */
  blockers: BlockerReading[];
  commentPosted: boolean;
  noteId?: number;
  noteUrl?: string;
  /** Set when the waiting comment could not be written. */
  noteError?: string;
  message: string;
};

type TaskPlanRead =
  | { kind: "none" }
  | { kind: "unreadable"; detail: string }
  | { kind: "read"; blockedBy: BlockedBy };

type WaitingPost = { posted: boolean; noteId?: number; error?: string };

function blockerStateOf(state: ChangeState): BlockerState {
  switch (state) {
    case "merged":
      return "merged";
    case "closed":
      return "closed";
    case "open":
    case "locked":
      return "open";
    default:
      return "unreadable";
  }
}

/** Locate the task plan among the merge request's changed files. */
async function selectTaskPlan(
  ctx: ToolContext,
  mrIid: number,
  ref: string,
  paths: readonly string[],
): Promise<{ path: string; text: string | null } | null> {
  if (paths.length === 1) {
    return { path: paths[0], text: await ctx.forge.getFile(paths[0], ref) };
  }
  const fetched: Array<{ path: string; text: string | null }> = [];
  for (const path of paths) {
    try {
      fetched.push({ path, text: await ctx.forge.getFile(path, ref) });
    } catch {
      fetched.push({ path, text: null });
    }
  }
  const named = fetched.filter((item) => {
    if (item.text === null) return false;
    return Number(parseFrontmatter(item.text).frontmatter.mr_iid) === mrIid;
  });
  return named.length === 1 ? named[0] : null;
}

async function readTaskPlan(
  ctx: ToolContext,
  mrIid: number,
  step: StepRunner,
): Promise<TaskPlanRead> {
  return await step.do("blocked-plan", async (): Promise<TaskPlanRead> => {
    try {
      const change = await ctx.forge.getChange(mrIid);
      const diffs = await ctx.forge.listChangeDiffs(mrIid);
      const paths = [
        ...new Set(
          diffs
            .filter((diff) =>
              !diff.deletedFile && TASK_PLAN_PATH.test(diff.newPath)
            )
            .map((diff) => diff.newPath),
        ),
      ];
      if (paths.length === 0) return { kind: "none" };
      const selected = await selectTaskPlan(
        ctx,
        mrIid,
        change.sourceBranch,
        paths,
      );
      if (!selected) {
        return {
          kind: "unreadable",
          detail: "more than one task plan changed and none names this merge request",
        };
      }
      if (selected.text === null) {
        return {
          kind: "unreadable",
          detail: `task plan ${selected.path} is not on ${change.sourceBranch}`,
        };
      }
      return { kind: "read", blockedBy: parseBlockedBy(selected.text) };
    } catch (error) {
      return { kind: "unreadable", detail: errorMessage(error) };
    }
  });
}

async function readBlockerStates(
  ctx: ToolContext,
  mrIids: readonly number[],
  step: StepRunner,
): Promise<Map<number, BlockerState>> {
  const readings = await step.do("blocked-blockers", async () => {
    const out: Array<{ mrIid: number; state: BlockerState }> = [];
    for (const mrIid of mrIids) {
      try {
        const change = await ctx.forge.getChange(mrIid);
        out.push({ mrIid, state: blockerStateOf(change.state) });
      } catch {
        out.push({ mrIid, state: "unreadable" });
      }
    }
    return out;
  });
  return new Map(readings.map((reading) => [reading.mrIid, reading.state]));
}

async function postWaitingComment(
  ctx: ToolContext,
  mrIid: number,
  wait: WaitDescription,
  signature: string,
  step: StepRunner,
): Promise<WaitingPost> {
  try {
    return await step.do("blocked-wait-note", async () => {
      let newest: string | null = null;
      try {
        const notes: ChangeNote[] = await ctx.forge.listChangeNotes(mrIid);
        newest = newestWaitingSignature(notes);
      } catch {
        newest = null;
      }
      if (newest === signature) return { posted: false };
      const created = await ctx.forge.addChangeNote(
        mrIid,
        attachSessionFooter(waitingCommentMarkdown(wait), ctx),
      );
      return { posted: true, noteId: created.id };
    });
  } catch (error) {
    return { posted: false, error: errorMessage(error) };
  }
}

function holdMessage(wait: WaitDescription, post: WaitingPost): string {
  const comment = post.posted
    ? "A waiting comment was posted."
    : post.error
    ? `The waiting comment could not be written (${post.error}); a later retry will post it once.`
    : "The newest waiting comment already names the same blockers and states, so no new comment was posted.";
  if (wait.reason === "blocked") {
    const named = wait.blockers.map((blocker) =>
      `!${blocker.mrIid} (${blockerStateText(blocker.state)})`
    ).join(", ");
    return `Stayed at ${STATUS.draft}: unmerged blockers ${named}. The task will be handed off once its blockers merge. ${comment}`;
  }
  if (wait.reason === "unreadable-list") {
    return `Stayed at ${STATUS.draft}: ${wait.detail}. The task will be handed off once its blockers merge. ${comment}`;
  }
  return `Stayed at ${STATUS.draft}: the task plan could not be read (${wait.detail}). ${comment}`;
}

/**
 * The hold result when the handoff must stay at draft, or null to proceed.
 *
 * Every read and the waiting-comment write run as durable steps. A failed
 * write still returns a hold result, so the task never moves to ready without
 * a comment and a later retry posts the comment once.
 */
export async function blockedHandoff(
  ctx: ToolContext,
  labels: readonly string[],
  step: StepRunner,
): Promise<HeldHandoff | null> {
  const mrIid = ctx.mrIid;
  if (!(mrIid > 0) || !labels.includes(KIT.task)) return null;

  const plan = await readTaskPlan(ctx, mrIid, step);
  let wait: WaitDescription;
  if (plan.kind === "none") return null;
  if (plan.kind === "unreadable") {
    wait = { reason: "unreadable-plan", detail: plan.detail };
  } else if (plan.blockedBy.kind === "none") {
    return null;
  } else if (plan.blockedBy.kind === "unparseable") {
    wait = { reason: "unreadable-list", detail: plan.blockedBy.detail };
  } else {
    const states = await readBlockerStates(ctx, plan.blockedBy.mrIids, step);
    const decision = decideBlockedHandoff(plan.blockedBy, states);
    if (decision.kind === "move") return null;
    wait = decision.wait;
  }

  const post = await postWaitingComment(
    ctx,
    mrIid,
    wait,
    waitSignature(wait),
    step,
  );
  const noteUrl = post.noteId !== undefined
    ? (await linksOf(ctx))?.changeNote(mrIid, post.noteId)
    : undefined;
  return {
    reason: wait.reason,
    blockers: wait.reason === "blocked" ? wait.blockers : [],
    commentPosted: post.posted,
    ...(post.noteId !== undefined ? { noteId: post.noteId } : {}),
    ...(noteUrl ? { noteUrl } : {}),
    ...(post.error ? { noteError: post.error } : {}),
    message: holdMessage(wait, post),
  };
}
