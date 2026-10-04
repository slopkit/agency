export const STATUS = {
  draft: "status::draft",
  ready: "status::ready",
  inProgress: "status::in-progress",
  readyForReview: "status::ready-for-review",
  changesRequested: "status::changes-requested",
  approved: "status::approved",
  testing: "status::testing",
  deployApproved: "status::deploy-approved",
  blocked: "status::blocked",
} as const;

export type MrStatus = (typeof STATUS)[keyof typeof STATUS];

export const KIT = {
  spec: "kit::spec",
  epic: "kit::epic",
  task: "kit::task",
  docs: "kit::docs",
  preview: "kit::preview",
  protector: "kit::protector",
} as const;

export type AgentRole =
  | "scaffolder"
  | "planner"
  | "developer"
  | "reviewer"
  | "tester"
  | "documenter"
  | "guardian";

export const ALL_AGENT_ROLES: readonly AgentRole[] = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
  "documenter",
  "guardian",
] as const;

const STATUS_VALUES = new Set<string>(Object.values(STATUS));

export function parseMrStatus(labels: string[]): MrStatus | null {
  for (const label of labels) {
    if (STATUS_VALUES.has(label)) return label as MrStatus;
  }
  return null;
}
