import type { AgentRole } from "../gitlab/labels.ts";
import { createMemoryTools } from "../memory/tools.ts";
import { isToolAllowed } from "./acl.ts";
import {
  createCommentTool,
  createMergeTool,
  createOpenDraftTool,
  createPushBranchTool,
  createSplitToPlansTool,
} from "./gitlab-actions.ts";
import { createSetStatusTool } from "./set-status.ts";
import {
  type ToolContext,
  type ToolName,
  ToolNotAllowedError,
} from "./types.ts";

export function createToolsForRole(role: AgentRole, ctx: ToolContext) {
  const tools = [];
  const bound = { ...ctx, role };

  if (isToolAllowed(role, "mr.setStatus")) {
    tools.push(createSetStatusTool(role, bound));
  }
  if (isToolAllowed(role, "mr.comment")) {
    tools.push(createCommentTool(bound));
  }
  if (isToolAllowed(role, "spec.splitToPlans")) {
    tools.push(createSplitToPlansTool(bound));
  }
  if (isToolAllowed(role, "mr.openDraft")) {
    tools.push(createOpenDraftTool(bound));
  }
  if (isToolAllowed(role, "git.pushBranch")) {
    tools.push(createPushBranchTool(bound));
  }
  if (isToolAllowed(role, "mr.merge")) {
    tools.push(createMergeTool(bound));
  }
  if (isToolAllowed(role, "memory.read")) {
    tools.push(...createMemoryTools(bound));
  }

  return tools;
}

export function assertToolAllowed(role: AgentRole, tool: ToolName): void {
  if (!isToolAllowed(role, tool)) {
    throw new ToolNotAllowedError(role, tool);
  }
}
