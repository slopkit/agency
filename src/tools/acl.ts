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
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    "mr.openDraft",
    "mr.updateDescription",
    "spec.splitToPlans",
    "git.pushBranch",
    "mr.retype",
    ...MEMORY_TOOLS,
  ],
  planner: [
    "mr.comment",
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    "mr.updateDescription",
    "git.pushBranch",
    "mr.retype",
    ...MEMORY_TOOLS,
  ],
  developer: [
    "mr.comment",
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    "mr.updateDescription",
    "git.pushBranch",
    "mr.merge",
    "mr.retype",
    ...MEMORY_TOOLS,
  ],
  reviewer: [
    "mr.comment",
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    ...MEMORY_TOOLS,
  ],
  tester: [
    "mr.comment",
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    ...MEMORY_TOOLS,
  ],
  documenter: [
    "mr.comment",
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    "mr.openDraft",
    "mr.updateDescription",
    "git.pushBranch",
    "mr.merge",
    ...MEMORY_TOOLS,
  ],
  guardian: [
    "mr.comment",
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    "mr.openDraft",
    "mr.updateDescription",
    "mr.merge",
    ...MEMORY_TOOLS,
  ],
  janitor: [
    "mr.comment",
    "mr.announce",
    "mr.askHuman",
    "mr.setStatus",
    "mr.openDraft",
    "mr.updateDescription",
    "git.pushBranch",
    "mr.merge",
    ...MEMORY_TOOLS,
  ],
  steward: [
    "mr.openDraft",
    "mr.updateDescription",
    "mr.askHuman",
    "session.transcripts",
    "web.search",
    ...MEMORY_TOOLS,
  ],
  // The operator is not a Flue role, so `createToolsForRole` never reads this
  // row at runtime: its tools reach it through the OpenCode adapters in
  // layers/agency (`tools.<name>.source`), written by the sibling task
  // `operator-tools-shared-core`. This row is the contract those adapters are
  // scoped to — do not delete it as "dead code".
  operator: [
    "mr.comment",
    "mr.askHuman",
    "mr.setStatus",
    "mr.openDraft",
    "mr.updateDescription",
    "mr.merge",
    "git.pushBranch",
    "spec.splitToPlans",
    "session.transcripts",
    "session.subscribe",
    "session.unsubscribe",
    "session.stop",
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

