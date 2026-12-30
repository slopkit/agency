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
import { errorMessage } from "../../src/errors.ts";
import type { ChangeEvent } from "../../src/forge/events.ts";
import type { AgentHandleResult } from "../webhook.ts";
import {
  wakeDependentTasks,
  type DependencyWakeReaders,
} from "./dependent-wake.ts";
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
  const readers = mergedClose ? null : closeReaders(ctx);
  if (readers) {
    try {
      dispatched += await wakeDependentTasks({
        projectId: ctx.projectId,
        ...(ctx.projectPath ? { projectPath: ctx.projectPath } : {}),
        token: ctx.apiToken,
        trigger: {
          kind: "closed",
          mrIid,
          ...(change.title ? { mrTitle: change.title } : {}),
        },
        gate: "on-listed-blocker",
        readers,
        deliver: ctx.deliver,
        dispatchDeps,
      });
    } catch (error) {
      // The seam already logs and swallows its own failures; this boundary
      // keeps a bug in it from changing the close's wipe or answer.
      console.error(
        `relay: dependency scan failed project=${ctx.projectId} ` +
          `mr=!${mrIid} (${errorMessage(error)})`,
      );
    }
  }
  return { dispatched };
}

function closeReaders(ctx: CloseHandlerInput): DependencyWakeReaders | null {
  const { listDraftTasks, listChangeFiles, readFileAtRef } = ctx;
  if (!listDraftTasks || !listChangeFiles || !readFileAtRef) return null;
  return {
    listDraftTasks,
    listChangeFiles,
    readFileAtRef,
    ...(ctx.readMr ? { readMr: ctx.readMr } : {}),
  };
}
