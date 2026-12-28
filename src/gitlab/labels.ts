export const STATUS = {
  draft: "status::draft",
  ready: "status::ready",
  inProgress: "status::in-progress",
  readyForReview: "status::ready-for-review",
  changesRequested: "status::changes-requested",
  approved: "status::approved",
  testing: "status::testing",
  testingDone: "status::testing-done",
  documenting: "status::documenting",
  documented: "status::documented",
  deployApproved: "status::deploy-approved",
  blocked: "status::blocked",
} as const;

export type MrStatus = (typeof STATUS)[keyof typeof STATUS];

/**
 * The human lane.
 *
 * `question` is the only human interaction the workflow asks for: an agent that
 * cannot decide calls `mr_ask_human`, which adds this label and posts the
 * question. A human reply (or removing the label) clears it and wakes the agent.
 * Nothing else needs a human — agents merge their own work.
 */
export const HUMAN = {
  question: "human::question",
} as const;

export type HumanLabel = (typeof HUMAN)[keyof typeof HUMAN];

export const KIT = {
  spec: "kit::spec",
  epic: "kit::epic",
  task: "kit::task",
  docs: "kit::docs",
  preview: "kit::preview",
  protector: "kit::protector",
  refactor: "kit::refactor",
  /**
   * Permanent marker: this MR's documentation step completed, whether it wrote
   * or deliberately skipped. The merge strip clears `status::*` only, so this
   * is what survives the merge and what the daily sweep reads to tell a
   * documented merge from one that never ran the step.
   */
  documented: "kit::documented",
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
  { name: KIT.refactor, color: "#008B8B", description: "Behavior-preserving refactor by the janitor" },
  {
    name: KIT.documented,
    color: "#2ECC71",
    description: "Documentation step done — permanent marker the merge keeps",
  },
  {
    name: HUMAN.question,
    color: "#B8860B",
    description: "An agent asked a human — reply on the MR to clear it",
  },
  { name: STATUS.draft, color: "#A8A8A8", description: "Draft — not started" },
  { name: STATUS.ready, color: "#1D76DB", description: "Ready to start" },
  { name: STATUS.inProgress, color: "#FBCA04", description: "An agent is working on it" },
  { name: STATUS.readyForReview, color: "#FC9403", description: "Awaiting review" },
  { name: STATUS.changesRequested, color: "#E11D21", description: "Changes requested" },
  { name: STATUS.approved, color: "#2EBE4E", description: "Approved" },
  { name: STATUS.testing, color: "#00BBDD", description: "Being tested" },
  { name: STATUS.testingDone, color: "#4E9A06", description: "Tested — waiting on documentation" },
  { name: STATUS.documenting, color: "#8E44AD", description: "The documenter is writing docs on this branch" },
  { name: STATUS.documented, color: "#2E8B57", description: "Docs written, or deliberately skipped" },
  { name: STATUS.deployApproved, color: "#0E8A16", description: "Deploy approved" },
  {
    name: STATUS.blocked,
    color: "#B60205",
    description: "Blocked — a person stopped this line; no agent can enter or leave it",
  },
];

export type AgentRole =
  | "scaffolder"
  | "planner"
  | "developer"
  | "reviewer"
  | "tester"
  | "documenter"
  | "guardian"
  | "janitor";

export const ALL_AGENT_ROLES: readonly AgentRole[] = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
  "documenter",
  "guardian",
  "janitor",
] as const;

const STATUS_VALUES = new Set<string>(Object.values(STATUS));

export function parseMrStatus(labels: string[]): MrStatus | null {
  for (const label of labels) {
    if (STATUS_VALUES.has(label)) return label as MrStatus;
  }
  return null;
}

/**
 * Whether a `kit::docs` MR is in the documenter's merge window: deploy
 * approval, or approval without a preview environment. The merge tool and the
 * pipeline wake read this same window.
 */
export function docsMergeReady(labels: string[]): boolean {
  if (!labels.includes(KIT.docs)) return false;
  const status = parseMrStatus(labels);
  return status === STATUS.deployApproved ||
    (status === STATUS.approved && !labels.includes(KIT.preview));
}

/**
 * Whether a label names a status, matched on the `status::` prefix.
 *
 * Deliberately not a membership test against `STATUS` (or `ROUND_STATUSES`):
 * that set lists the statuses this code knows how to transition, while GitLab
 * may carry one it does not — `status::draft` and `status::blocked` are labels
 * too. Only a prefix test answers "is this a status" for the whole namespace,
 * which is what the merge strip needs. One definition, so the merge tool and
 * the relay cannot disagree about what counts and leave a label behind.
 */
export function isStatusLabel(label: string): boolean {
  return label.startsWith("status::");
}

/**
 * Whether a label names a kit kind, matched on the `kit::` prefix.
 *
 * Prefix, not membership in `KIT`: a change that can wake an agent is decided
 * by the namespace, so a kind added on the GitLab side counts before this
 * package knows it.
 */
export function isKitLabel(label: string): boolean {
  return label.startsWith("kit::");
}

/**
 * Whether a label belongs to the human lane, matched on the `human::` prefix.
 * `human::question` is the only member today; the prefix is the namespace.
 */
export function isHumanLabel(label: string): boolean {
  return label.startsWith("human::");
}

/**
 * `labels` with the live-work markers removed: every `status::*` entry and an
 * open `human::question`. Both describe a state an MR can be in only while it
 * is open; a merged MR cannot be answered or advanced. Unrelated labels survive.
 */
export function withoutLiveWorkLabels(labels: readonly string[]): string[] {
  return labels.filter((label) =>
    !isStatusLabel(label) && label !== HUMAN.question
  );
}
