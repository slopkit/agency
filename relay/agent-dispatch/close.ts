/**
 * The close event's handler: a closed merge request's sessions are wiped with
 * `mr_closed`. A close that left the merge request unmerged also runs the
 * dependency scan, so a task whose plan lists the closed merge request as a
 * blocker wakes its planner to re-evaluate the order; the scan runs after the
 * wipe, in its own error boundary, and only when its readers were wired.
 *
 * A close never clears a label and stops before the wipe when the relay has no
 * runtime.
 */
import type { ChangeEvent } from "../../src/forge/events.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { wakeDependents } from "./dependent-wake.ts";
import { logChangeEntry, missingRuntime, type RunWork } from "./shared.ts";
import type { CloseDispatchSlice, DispatchSink } from "./types.ts";
import { wipeWork } from "./wipe.ts";

export type CloseHandlerInput = CloseDispatchSlice & {
  run: RunWork;
  /** Raw delivery for dependency wakes; bypasses the event's closure. */
  deliver: DispatchSink;
};

export async function handleCloseEvent(
  event: ChangeEvent,
  ctx: CloseHandlerInput,
): Promise<AgentHandleResult> {
  const { change } = event;
  const mrIid = change.number;
  logChangeEntry(ctx, event.action, mrIid, change.labels);
  const dispatchDeps = ctx.dispatchDeps;
  if (!dispatchDeps) return missingRuntime();
  await ctx.run(wipeWork({
    projectId: ctx.projectId,
    mrIid,
    mrId: change.id,
    reason: "mr_closed",
  }));

  let dispatched = 1;
  // A close event can describe a merge (GitLab sends both facts on some
  // hosts); that is the merge path's wake, not a close without merging.
  const mergedClose = change.state === "merged" || change.mergedAt != null;
  if (!mergedClose) {
    dispatched += await wakeDependents(
      { ...ctx, dispatchDeps },
      {
        kind: "closed",
        mrIid,
        ...(change.title ? { mrTitle: change.title } : {}),
      },
      "on-listed-blocker",
    );
  }
  return { dispatched };
}
