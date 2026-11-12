/**
 * The start note: one short note saying what this wake is about to change.
 *
 * Two things make it more than a comment. The body carries a mark written here,
 * never by the model, so preflight can tell a start note from a report and keep
 * the report as its anchor (`src/gitlab/start-note.ts`). And the latch is per
 * turn: a wake announces once, a second call in the same turn is answered and
 * posts nothing, and the next wake on the same session announces again.
 */
import { startNoteBody } from "../../gitlab/start-note.ts";
import { assertAllowed } from "./acl.ts";
import { attachSessionFooter } from "./gitlab-actions.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";

/** One turn's announcement latch. */
export type StartNoteLatch = {
  /** True when this turn already announced. */
  taken: () => boolean;
  /** Record the announcement for this turn. */
  claim: () => void;
};

/**
 * A latch for one render: `posted` is the persisted "this turn announced" flag,
 * `markPosted` writes it.
 *
 * The local copy covers two calls in one model response, which share the render
 * that declared them — the persisted flag only reaches the next render. The
 * agent's `useAgentStart` hook clears the flag for each new wake, so a later
 * wake announces again and the latch never silences a second run.
 */
export function createStartNoteLatch(
  posted: boolean,
  markPosted: () => void,
): StartNoteLatch {
  let claimed = posted;
  return {
    taken: () => claimed,
    claim: () => {
      if (claimed) return;
      claimed = true;
      markPosted();
    },
  };
}

export type AnnounceOutput = {
  posted: boolean;
  reason: string;
  noteId: number;
  mrIid: number;
};

export async function announce(
  ctx: ToolContext,
  args: { body: string },
  latch: StartNoteLatch,
  step: StepRunner,
): Promise<AnnounceOutput> {
  assertAllowed(ctx, "mr.announce");
  const text = args.body.trim();
  if (!text) {
    throw new Error("mr_announce needs one sentence naming the work");
  }
  const mrIid = ctx.mrIid;
  // A survey, a daily run or a default-branch push has no MR to announce on.
  // No note, and no error to spend a tool call on.
  if (!(mrIid > 0)) {
    return { posted: false, reason: "no_merge_request", noteId: 0, mrIid: 0 };
  }
  if (latch.taken()) {
    return { posted: false, reason: "already_announced", noteId: 0, mrIid };
  }
  // Claim before the write: a failed post must not turn one turn into two
  // start notes on the retry.
  latch.claim();
  const note = await step.do("announce", () =>
    ctx.gitlab.createMrNote(
      mrIid,
      attachSessionFooter(startNoteBody(text), ctx),
    )
  );
  return { posted: true, reason: "", noteId: note.id, mrIid };
}
