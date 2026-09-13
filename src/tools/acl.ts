import type { AgentRole } from "../gitlab/labels.ts";
import type { ToolName } from "./types.ts";

const MEMORY_TOOLS = [
  "memory.read",
  "memory.write",
  "memory.search",
  "memory.list",
] as const satisfies readonly ToolName[];

const ALLOWED: Record<AgentRole, readonly ToolName[]> = {
  scaffolder: [
    "mr.comment",
    "mr.setStatus",
    "mr.openDraft",
    "spec.splitToPlans",
    "git.pushBranch",
    ...MEMORY_TOOLS,
  ],
  planner: ["mr.comment", "mr.setStatus", "git.pushBranch", ...MEMORY_TOOLS],
  developer: [
    "mr.comment",
    "mr.setStatus",
    "git.pushBranch",
    "mr.merge",
    ...MEMORY_TOOLS,
  ],
  reviewer: ["mr.comment", "mr.setStatus", ...MEMORY_TOOLS],
  tester: ["mr.comment", "mr.setStatus", ...MEMORY_TOOLS],
  documenter: [
    "mr.comment",
    "mr.setStatus",
    "mr.openDraft",
    "git.pushBranch",
    "mr.merge",
    ...MEMORY_TOOLS,
  ],
};

export function isToolAllowed(role: AgentRole, tool: ToolName): boolean {
  return ALLOWED[role].includes(tool);
}

export function toolsAllowedForRole(role: AgentRole): readonly ToolName[] {
  return ALLOWED[role];
}
