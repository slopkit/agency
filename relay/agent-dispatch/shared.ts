/**
 * The one dispatch closure every event handler calls.
 *
 * It owns the shared rules — subscription-line enrichment for an agent wake
 * with a message, the missing-runtime rejection, and the default project path
 * — so no handler restates them.
 */
import type { ForgeEvent } from "../../src/forge/events.ts";
import type { AgentWork } from "../../src/relay/types.ts";
import { MISSING_RUNTIME } from "../env-deps.ts";
import { dispatchAgentWork } from "../dispatch.ts";
import type { AgentHandleResult } from "../webhook.ts";
import type { DispatchClosureInput, DispatchSink } from "./types.ts";

export type RunWork = (work: AgentWork) => Promise<unknown>;

export function createDispatchClosure(
  input: DispatchClosureInput,
  event?: ForgeEvent,
): RunWork {
  const deliver: DispatchSink = input.dispatch ?? dispatchAgentWork;
  return (work) => {
    if (!input.dispatchDeps) return Promise.reject(new Error(MISSING_RUNTIME));
    // Enrich, do not re-dispatch: a subscribed MR that has an agent-facing
    // dispatch (a label-flip wake) carries the subscription line in that same
    // message. Mechanical runs are deliberately left alone — the scaffolder
    // split prompt is a scripted instruction where "decide whether to act"
    // invites deliberation, and `wipe` has no message at all.
    const enrich = input.subscriptionLine && work.mode === "agent" &&
      work.message;
    const message = enrich
      ? `${input.subscriptionLine}\n\n${work.message}`
      : work.message;
    return deliver(
      {
        ...work,
        message,
        projectPath: work.projectPath ?? input.projectPath,
        // A pipeline event carries no change state; its wake read an open MR.
        ...(event && "change" in event && event.change?.state !== "open"
          ? { mrNotOpenAtWake: true }
          : {}),
      },
      input.dispatchDeps,
    );
  };
}

export function missingRuntime(): AgentHandleResult {
  return { dispatched: 0, error: MISSING_RUNTIME };
}

/**
 * The change delivery's entry line, printed once per delivery before any
 * action runs. Every change handler shares it, so no action prints it twice.
 */
export function logChangeEntry(
  ctx: { projectId: string },
  action: string,
  mrIid: number,
  labels: readonly string[],
): void {
  console.log(
    `relay: mr project=${ctx.projectId} mr=!${mrIid} action=${action} ` +
      `labels=${labels.join(",") || "(none)"}`,
  );
}
