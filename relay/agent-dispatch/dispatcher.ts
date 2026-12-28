/**
 * One dispatch entry for agent wake events: it builds the shared dispatch
 * closure once and maps each event kind to its handler. An unknown kind
 * returns null with no side effect.
 */
import type { ForgeEvent } from "../../src/forge/events.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { handleCiEvent } from "./ci.ts";
import { handleNoteEvent } from "./note.ts";
import { createDispatchClosure } from "./shared.ts";
import type { AgentDispatchInput } from "./types.ts";

export async function dispatchAgentEvent(
  event: ForgeEvent,
  input: AgentDispatchInput,
): Promise<AgentHandleResult> {
  const run = createDispatchClosure(input);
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
      ciCapNotified: input.ciCapNotified,
      run,
    });
  }
  return null;
}
