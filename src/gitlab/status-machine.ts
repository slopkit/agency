import {
  type AgentRole,
  type MrStatus,
  STATUS,
} from "./labels.ts";

export type StatusSideEffect =
  | "ensure_draft"
  | "undraft"
  | "note_changes_requested"
  /**
   * Add the permanent `kit::documented` marker. It survives the merge strip, so
   * a merged MR still says whether the documentation step ran.
   */
  | "mark_documented";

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
 *
 * The list holds verdicts, not flow steps. `testing-done`, `documenting`, and
 * `documented` arrive once per pass by a machine that is following the flow, so
 * counting them would spend the budget on the walk instead of on the work.
 */
export const ROUND_STATUSES: readonly MrStatus[] = [
  STATUS.changesRequested,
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
    // approval: no merge waits on a GitLab approval.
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
    // The code path ends the tester's part. Documentation starts from here, so
    // the documenter never reads an MR the tester has not signed off.
    from: STATUS.testing,
    to: STATUS.testingDone,
    roles: ["tester"],
    sideEffects: [],
  },
  {
    // A `kit::docs` MR never reaches this edge: it is already documentation.
    // `setStatus` refuses it there, so the exemption lives in one place.
    from: STATUS.testingDone,
    to: STATUS.documenting,
    roles: ["documenter"],
    sideEffects: [],
  },
  {
    from: STATUS.documenting,
    to: STATUS.documented,
    roles: ["documenter"],
    sideEffects: ["mark_documented"],
  },
  {
    // The docs pass. The reviewer already saw the code at ready-for-review, so
    // this is the same session re-reading the diff with documentation in it.
    from: STATUS.documented,
    to: STATUS.deployApproved,
    roles: ["reviewer"],
    sideEffects: [],
  },
  {
    from: STATUS.documented,
    to: STATUS.changesRequested,
    roles: ["reviewer"],
    sideEffects: ["note_changes_requested"],
  },
  {
    from: STATUS.changesRequested,
    to: STATUS.documenting,
    roles: ["documenter"],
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
