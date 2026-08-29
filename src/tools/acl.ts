import type { AgentRole } from "../gitlab/labels.ts";
import type { ToolName } from "./types.ts";

const ALLOWED: Record<AgentRole, readonly ToolName[]> = {
  scaffolder: [
    "mr.comment",
    "mr.setStatus",
    "mr.openDraft",
    "spec.splitToPlans",
    "git.pushBranch",
  ],
  planner: ["mr.comment", "mr.setStatus", "git.pushBranch"],
  developer: ["mr.comment", "mr.setStatus", "git.pushBranch"],
  reviewer: ["mr.comment", "mr.setStatus"],
  tester: ["mr.comment", "mr.setStatus"],
};

export function isToolAllowed(role: AgentRole, tool: ToolName): boolean {
  return ALLOWED[role].includes(tool);
}

export function toolsAllowedForRole(role: AgentRole): readonly ToolName[] {
  return ALLOWED[role];
}
