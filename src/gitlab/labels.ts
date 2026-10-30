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

/**
 * What the human says, not what an agent says. No role's ACL can write these;
 * the one agent-adjacent writer is the relay mirroring a native GitLab approval
 * (`approved` webhook → `human::approved`), which is a recording, not a vote.
 */
export const HUMAN = {
  approved: "human::approved",
} as const;

export type HumanLabel = (typeof HUMAN)[keyof typeof HUMAN];

export const KIT = {
  spec: "kit::spec",
  epic: "kit::epic",
  task: "kit::task",
  docs: "kit::docs",
  preview: "kit::preview",
  protector: "kit::protector",
} as const;

/** A GitLab label with the palette the agency applies to every project. */
export type LabelDefinition = {
  /** GitLab label name, e.g. `status::approved`. */
  name: string;
  /** Six-digit hex with a leading `#`, e.g. `#2EBE4E`. */
  color: string;
  description: string;
};

/**
 * Single source of truth for the agency label palette. `scripts/ensure-labels.ts`
 * upserts this into every enrolled project via the `kit:ensure-labels` job, and
 * the integration test seeds from it. Colors are unique so kinds and statuses
 * stay visually distinguishable. Grouped by intent:
 * `kit::*` kinds are cool blues/purples/greens; `status::*` runs grey → blue →
 * amber → red → green, with blocked the darkest red.
 */
export const LABEL_CATALOG: readonly LabelDefinition[] = [
  { name: KIT.spec, color: "#7B68EE", description: "Spec / planning work item" },
  { name: KIT.epic, color: "#428BCA", description: "Epic work item" },
  { name: KIT.task, color: "#5CB85C", description: "Task work item" },
  { name: KIT.docs, color: "#5BC0DE", description: "Documentation work item" },
  { name: KIT.preview, color: "#E67E22", description: "Has a preview environment" },
  { name: KIT.protector, color: "#6F42C1", description: "Protector refactor-only change" },
  {
    name: HUMAN.approved,
    color: "#0B6E4F",
    description: "A human approved this MR — the only merge gate",
  },
  { name: STATUS.draft, color: "#A8A8A8", description: "Draft — not started" },
  { name: STATUS.ready, color: "#1D76DB", description: "Ready to start" },
  { name: STATUS.inProgress, color: "#FBCA04", description: "An agent is working on it" },
  { name: STATUS.readyForReview, color: "#FC9403", description: "Awaiting review" },
  { name: STATUS.changesRequested, color: "#E11D21", description: "Changes requested" },
  { name: STATUS.approved, color: "#2EBE4E", description: "Approved" },
  { name: STATUS.testing, color: "#00BBDD", description: "Being tested" },
  { name: STATUS.deployApproved, color: "#0E8A16", description: "Deploy approved" },
  { name: STATUS.blocked, color: "#B60205", description: "Blocked — needs a human" },
];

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
