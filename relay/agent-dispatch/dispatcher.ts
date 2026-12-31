/**
 * One dispatch entry for agent wake events: it builds the shared dispatch
 * closure once and maps each event kind to its handler. An unknown kind or
 * action returns null with no side effect.
 */
import type { ForgeEvent } from "../../src/forge/events.ts";
import { dispatchAgentWork } from "../dispatch.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { handleCiEvent } from "./ci.ts";
import { handleCloseEvent } from "./close.ts";
import { handleMergeEvent } from "./merge.ts";
import { handleNoteEvent } from "./note.ts";
import { handleOpenEvent } from "./open.ts";
import { handleReopenEvent } from "./reopen.ts";
import { createDispatchClosure, logChangeEntry } from "./shared.ts";
import { handleUpdateEvent } from "./update.ts";
import type { AgentDispatchInput } from "./types.ts";

export async function dispatchAgentEvent(
  event: ForgeEvent,
  input: AgentDispatchInput,
): Promise<AgentHandleResult> {
  const run = createDispatchClosure(input, event);
  if (event.kind === "note") {
    return await handleNoteEvent(event, {
      connection: input.connection,
      projectId: input.projectId,
      gitlabUrl: input.gitlabUrl,
      apiToken: input.apiToken,
      dispatchDeps: input.dispatchDeps,
      fetchPrevNote: input.fetchPrevNote,
      isOperatorActor: input.isOperatorActor,
      readMr: input.readMr,
      writeMrLabels: input.writeMrLabels,
      defaultBranch: input.defaultBranch,
      labelWakes: input.labelWakes,
      openIssueLane: input.openIssueLane,
      run,
    });
  }
  if (event.kind === "ci") {
    return await handleCiEvent(event, {
      projectId: input.projectId,
      apiToken: input.apiToken,
      dispatchDeps: input.dispatchDeps,
      readMr: input.readMr,
      readMrPipelines: input.readMrPipelines,
      readRunJobs: input.readRunJobs,
      ciCapNotified: input.ciCapNotified,
      run,
    });
  }
  if (event.kind === "change") {
    if (event.action === "open") {
      return await handleOpenEvent(event, {
        connection: input.connection,
        projectId: input.projectId,
        apiToken: input.apiToken,
        dispatchDeps: input.dispatchDeps,
        env: input.env,
        writeMrLabels: input.writeMrLabels,
        labelWakes: input.labelWakes,
        run,
      });
    }
    if (event.action === "update") {
      return await handleUpdateEvent(event, {
        connection: input.connection,
        projectId: input.projectId,
        apiToken: input.apiToken,
        dispatchDeps: input.dispatchDeps,
        env: input.env,
        readMr: input.readMr,
        labelWakes: input.labelWakes,
        labelSettleMs: input.labelSettleMs,
        run,
      });
    }
    if (event.action === "reopen") {
      return await handleReopenEvent(event, {
        projectId: input.projectId,
        markColdStart: input.markColdStart,
      });
    }
    if (event.action === "close") {
      return await handleCloseEvent(event, {
        projectId: input.projectId,
        ...(input.projectPath ? { projectPath: input.projectPath } : {}),
        apiToken: input.apiToken,
        dispatchDeps: input.dispatchDeps,
        readMr: input.readMr,
        listDraftTasks: input.listDraftTasks,
        listChangeFiles: input.listChangeFiles,
        readFileAtRef: input.readFileAtRef,
        run,
        // Raw delivery: a dependency wake carries the dependent task's own
        // context, never the close event's subscription line or state stamp.
        deliver: input.dispatch ?? dispatchAgentWork,
      });
    }
    if (event.action === "merge") {
      return await handleMergeEvent(event, {
        projectId: input.projectId,
        ...(input.projectPath ? { projectPath: input.projectPath } : {}),
        apiToken: input.apiToken,
        dispatchDeps: input.dispatchDeps,
        readMr: input.readMr,
        listDraftTasks: input.listDraftTasks,
        listChangeFiles: input.listChangeFiles,
        readFileAtRef: input.readFileAtRef,
        writeMrLabels: input.writeMrLabels,
        closeIssueLane: input.closeIssueLane,
        env: input.env,
        run,
        // Raw delivery: a dependency wake carries the dependent task's own
        // context, never the merge event's subscription line or state stamp.
        deliver: input.dispatch ?? dispatchAgentWork,
      });
    }
    // An unhandled action (approved, assigned, review_requested, ...) still
    // records the delivery before the dispatcher ignores it, as the change
    // branch did before its actions moved out.
    logChangeEntry(
      { projectId: input.projectId },
      event.action,
      event.change.number,
      event.change.labels,
    );
    return null;
  }
  return null;
}
