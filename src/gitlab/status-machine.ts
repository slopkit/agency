import {
  type AgentRole,
  ALL_AGENT_ROLES,
  type MrStatus,
  STATUS,
} from "./labels.ts";

export type StatusSideEffect =
  | "ensure_draft"
  | "undraft"
  | "note_changes_requested"
  | "post_block_summary";

export type StatusTransition = {
  from: MrStatus;
  to: MrStatus;
  roles: readonly AgentRole[];
  sideEffects: readonly StatusSideEffect[];
};

const NON_BLOCKED: MrStatus[] = Object.values(STATUS).filter(
  (status) => status !== STATUS.blocked,
);

/**
 * Statuses whose arrival starts a review/test round.
 *
 * One list, used by both the gate (`setStatus` checks the budget when the
 * target is here) and the counter (`countReviewTestRounds` counts `add` events
 * for exactly these). They used to be two lists, so `approved` and
 * `deploy-approved` were gated but never counted — a gate that could not spend
 * its budget.
 */
export const ROUND_STATUSES: readonly MrStatus[] = [
  STATUS.readyForReview,
  STATUS.changesRequested,
  STATUS.testing,
  STATUS.approved,
  STATUS.deployApproved,
];

const baseTransitions: StatusTransition[] = [
  {
    from: STATUS.draft,
    to: STATUS.ready,
    roles: ["scaffolder", "planner", "janitor"],
    sideEffects: ["ensure_draft"],
  },
  {
    from: STATUS.ready,
    to: STATUS.inProgress,
    roles: ["developer", "janitor"],
    sideEffects: [],
  },
  {
    from: STATUS.inProgress,
    to: STATUS.readyForReview,
    roles: ["developer", "janitor"],
    sideEffects: ["undraft"],
  },
  {
    from: STATUS.readyForReview,
    to: STATUS.changesRequested,
    roles: ["reviewer"],
    sideEffects: ["note_changes_requested"],
  },
  {
    from: STATUS.readyForReview,
    to: STATUS.approved,
    // The reviewer's `approved` is a signal to the tester, not a GitLab
    // approval: only a human approves in GitLab, and only that gates a merge.
    roles: ["reviewer"],
    sideEffects: [],
  },
  {
    from: STATUS.changesRequested,
    to: STATUS.inProgress,
    roles: ["developer", "janitor"],
    sideEffects: [],
  },
  {
    from: STATUS.changesRequested,
    to: STATUS.readyForReview,
    roles: ["developer", "documenter", "janitor"],
    sideEffects: ["undraft"],
  },
  {
    from: STATUS.approved,
    to: STATUS.testing,
    roles: ["tester"],
    sideEffects: [],
  },
  {
    from: STATUS.approved,
    to: STATUS.deployApproved,
    roles: ["tester"],
    sideEffects: [],
  },
  {
    from: STATUS.testing,
    to: STATUS.changesRequested,
    roles: ["tester"],
    sideEffects: [],
  },
  {
    from: STATUS.testing,
    to: STATUS.deployApproved,
    roles: ["tester"],
    sideEffects: [],
  },
  {
    from: STATUS.deployApproved,
    to: STATUS.changesRequested,
    roles: ["guardian", "janitor"],
    sideEffects: ["note_changes_requested"],
  },
];

const blockTransitions: StatusTransition[] = NON_BLOCKED.map((from) => ({
  from,
  to: STATUS.blocked,
  roles: ALL_AGENT_ROLES,
  sideEffects: ["post_block_summary"] as const,
}));

export const STATUS_TRANSITIONS: readonly StatusTransition[] = [
  ...baseTransitions,
  ...blockTransitions,
];

export function canTransition(
  role: AgentRole,
  from: MrStatus,
  to: MrStatus,
): boolean {
  return STATUS_TRANSITIONS.some(
    (t) => t.from === from && t.to === to && t.roles.includes(role),
  );
}

export function transitionsForRole(role: AgentRole): StatusTransition[] {
  return STATUS_TRANSITIONS.filter((t) => t.roles.includes(role));
}

export function transitionsFrom(
  role: AgentRole,
  from: MrStatus,
): StatusTransition[] {
  return STATUS_TRANSITIONS.filter((t) =>
    t.from === from && t.roles.includes(role)
  );
}

export function sideEffectsFor(
  from: MrStatus,
  to: MrStatus,
): readonly StatusSideEffect[] {
  const edge = STATUS_TRANSITIONS.find((t) => t.from === from && t.to === to);
  return edge?.sideEffects ?? [];
}
