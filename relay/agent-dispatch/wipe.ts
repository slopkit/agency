/**
 * The session-clearing work a close or merge delivers. A wipe has no prompt:
 * the runtime drops the merge request's sessions.
 */
import type { AgentWork } from "../../src/relay/types.ts";

export function wipeWork(
  opts: {
    projectId: string;
    mrIid: number;
    mrId: number;
    reason: string;
  },
): AgentWork {
  return {
    projectId: opts.projectId,
    mrIid: opts.mrIid,
    mrId: opts.mrId,
    role: "wipe",
    mode: "wipe",
    message: "",
    reason: opts.reason,
  };
}
