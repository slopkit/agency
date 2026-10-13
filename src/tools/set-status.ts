/**
 * Flue wrapper for the role-scoped setStatus tool. The body lives in
 * `src/tools/core/set-status.ts` (Flue-free, shared with the OpenCode
 * adapters).
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import type { AgentRole, MrStatus } from "../gitlab/labels.ts";
import {
  allowedTargets,
  setStatus,
  setStatusToolDescription,
} from "./core/set-status.ts";
import type { ToolContext } from "./types.ts";

export { setStatusToolDescription };

/**
 * Role-scoped setStatus tool: description and input enum list only legal targets.
 * Validates (from→to) for the role, enforces round budget, then applyStatusChange
 * (labels + side effects) in one call.
 */
export function createSetStatusTool(role: AgentRole, ctx: ToolContext) {
  const targets = allowedTargets(role);
  if (targets.length === 0) {
    throw new Error(`Role ${role} has no status transitions`);
  }

  const toSchema = v.picklist(targets as [MrStatus, ...MrStatus[]]);

  return defineTool({
    name: "mr_set_status",
    description: setStatusToolDescription(role),
    input: v.object({ to: toSchema }),
    durable: true,
    async run({ data, step }) {
      return { output: await setStatus(role, ctx, { to: data.to }, step) };
    },
  });
}
