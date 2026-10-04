import type { KitRole } from "../roles.ts";
import type { ToolName } from "./types.ts";

const MEMORY_TOOLS = [
  "memory.read",
  "memory.write",
  "memory.search",
  "memory.list",
] as const satisfies readonly ToolName[];

const ALLOWED: Record<KitRole, readonly ToolName[]> = {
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
  guardian: [
    "mr.comment",
    "mr.setStatus",
    "mr.openDraft",
    "mr.merge",
    ...MEMORY_TOOLS,
  ],
  steward: [
    "mr.openDraft",
    "session.transcripts",
    "web.search",
    ...MEMORY_TOOLS,
  ],
};

export function isToolAllowed(role: KitRole, tool: ToolName): boolean {
  return ALLOWED[role].includes(tool);
}

export function toolsAllowedForRole(role: KitRole): readonly ToolName[] {
  return ALLOWED[role];
}

export const STEWARD_ALLOWED: readonly ToolName[] = ALLOWED.steward;
