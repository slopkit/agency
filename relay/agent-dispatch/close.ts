/**
 * The close event's handler: a closed merge request's sessions are wiped with
 * `mr_closed`. A close never clears a label and stops before the wipe when the
 * relay has no runtime.
 */
import type { ChangeEvent } from "../../src/forge/events.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { logChangeEntry, missingRuntime, type RunWork } from "./shared.ts";
import type { CloseDispatchSlice } from "./types.ts";
import { wipeWork } from "./wipe.ts";

export type CloseHandlerInput = CloseDispatchSlice & { run: RunWork };

export async function handleCloseEvent(
  event: ChangeEvent,
  ctx: CloseHandlerInput,
): Promise<AgentHandleResult> {
  const { change } = event;
  const mrIid = change.number;
  logChangeEntry(ctx, event.action, mrIid, change.labels);
  if (!ctx.dispatchDeps) return missingRuntime();
  await ctx.run(wipeWork({
    projectId: ctx.projectId,
    mrIid,
    mrId: change.id,
    reason: "mr_closed",
  }));
  return { dispatched: 1 };
}
