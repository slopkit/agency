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
} as const;

export type AgentRole =
  | "scaffolder"
  | "planner"
  | "developer"
  | "reviewer"
  | "tester";

export const ALL_AGENT_ROLES: readonly AgentRole[] = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
] as const;

/** One-shot agent selection for the next MR pipeline (relay sets; agent job clears). */
export const NEXT_PREFIX = "next::";

export function nextLabelForRole(role: AgentRole): string {
  return `${NEXT_PREFIX}${role}`;
}

export function parseNextRole(labels: string[]): AgentRole | null {
  for (const label of labels) {
    if (!label.startsWith(NEXT_PREFIX)) continue;
    const role = label.slice(NEXT_PREFIX.length);
    if ((ALL_AGENT_ROLES as readonly string[]).includes(role)) {
      return role as AgentRole;
    }
  }
  return null;
}

export function stripNextLabels(labels: string[]): string[] {
  return labels.filter((l) => !l.startsWith(NEXT_PREFIX));
}

/** Remove only `next::<role>` so other roles' one-shots stay queued. */
export function stripNextLabelForRole(
  labels: string[],
  role: AgentRole,
): string[] {
  const target = nextLabelForRole(role);
  return labels.filter((l) => l !== target);
}

const STATUS_VALUES = new Set<string>(Object.values(STATUS));

export function parseMrStatus(labels: string[]): MrStatus | null {
  for (const label of labels) {
    if (STATUS_VALUES.has(label)) return label as MrStatus;
  }
  return null;
}
