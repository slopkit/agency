import type { AgentRole } from "../gitlab/labels.ts";
import { isAgentRole, type KitRole } from "../roles.ts";
import { createMemoryTools } from "../memory/tools.ts";
import { isToolAllowed } from "./acl.ts";
import {
  createCommentTool,
  createMergeTool,
  createOpenDraftTool,
  createPushBranchTool,
  createRetypeTool,
  createRevokeApprovalTool,
  createSplitToPlansTool,
  createUpdateDescriptionTool,
} from "./gitlab-actions.ts";
import { createSetStatusTool } from "./set-status.ts";
import { createSessionTranscriptsTool } from "./session-transcripts.ts";
import { createWebSearchTool } from "./web-search.ts";
import type { ToolContext } from "./types.ts";

export function createToolsForRole(role: KitRole, ctx: ToolContext) {
  const tools = [];
  const bound = { ...ctx, role };

  // Flue-composed roles only: the operator is an OpenCode role (see roles.ts) and
  // gets its tools from layers/agency's `tools.<name>.source` adapters, not here.
  // Keep this gate on isAgentRole so a mistaken mountAgentRuntime("operator") fails
  // loudly instead of mounting a state-machine tool the operator must not have.
  if (isToolAllowed(role, "mr.setStatus") && isAgentRole(role)) {
    tools.push(createSetStatusTool(role as AgentRole, bound));
  }
  if (isToolAllowed(role, "mr.comment")) {
    tools.push(createCommentTool(bound));
  }
  if (isToolAllowed(role, "spec.splitToPlans") && isAgentRole(role)) {
    tools.push(createSplitToPlansTool(bound));
  }
  if (isToolAllowed(role, "mr.openDraft")) {
    tools.push(createOpenDraftTool(bound));
  }
  if (isToolAllowed(role, "mr.updateDescription")) {
    tools.push(createUpdateDescriptionTool(bound));
  }
  if (isToolAllowed(role, "git.pushBranch")) {
    tools.push(createPushBranchTool(bound));
  }
  if (isToolAllowed(role, "mr.merge") && isAgentRole(role)) {
    tools.push(createMergeTool(bound));
  }
  if (isToolAllowed(role, "mr.revokeApproval")) {
    tools.push(createRevokeApprovalTool(bound));
  }
  if (isToolAllowed(role, "mr.retype")) {
    tools.push(createRetypeTool(bound));
  }
  if (isToolAllowed(role, "session.transcripts")) {
    tools.push(createSessionTranscriptsTool(bound));
  }
  if (isToolAllowed(role, "web.search")) {
    tools.push(createWebSearchTool(bound));
  }
  if (isToolAllowed(role, "memory.read")) {
    tools.push(...createMemoryTools(bound));
  }

  return tools;
}

export function createStewardTools(ctx: ToolContext & { role: "steward" }) {
  return createToolsForRole("steward", ctx);
}
