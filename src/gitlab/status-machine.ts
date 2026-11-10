import {
  type AgentRole,
  type MrStatus,
  STATUS,
} from "./labels.ts";

export type StatusSideEffect =
  | "ensure_draft"
  | "undraft"
  | "note_changes_requested";

export type StatusTransition = {
  from: MrStatus;
  to: MrStatus;
  roles: readonly AgentRole[];
  sideEffects: readonly StatusSideEffect[];
};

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

/**
 * Agent edges only. `status::blocked` has no agent edge in either direction:
 * a person sets it to stop the line, and a person clears it. An agent that
 * cannot continue calls `mr_ask_human` and stops, which keeps `human::question`
 * — the workflow's one "I need a human" signal — as the only thing that asks
 * for a person.
 */
export const STATUS_TRANSITIONS: readonly StatusTransition[] = baseTransitions;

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
