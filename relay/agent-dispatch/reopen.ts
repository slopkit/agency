/**
 * The reopen event's handler: reopening a merge request asks the next session
 * to read the tree again instead of resuming a stale cold start. It has no
 * runtime guard and dispatches nothing.
 */
import type { ChangeEvent } from "../../src/forge/events.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { logChangeEntry } from "./shared.ts";
import type { ReopenDispatchSlice } from "./types.ts";

export type ReopenHandlerInput = ReopenDispatchSlice;

export async function handleReopenEvent(
  event: ChangeEvent,
  ctx: ReopenHandlerInput,
): Promise<AgentHandleResult> {
  const { change } = event;
  const mrIid = change.number;
  logChangeEntry(ctx, event.action, mrIid, change.labels);
  await ctx.markColdStart(ctx.projectId, mrIid);
  console.log(
    `relay: cold-start hint project=${ctx.projectId} mr=!${mrIid}`,
  );
  return { dispatched: 0 };
}
