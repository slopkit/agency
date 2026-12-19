/**
 * What a person may do to a task from the console, and what each action
 * changes. Pure: the live side (`live.ts`) reads the change and applies the
 * plan with the person's own token, so the forge's permissions still decide.
 *
 * The status actions are the three the workflow leaves to a person:
 *
 * - approve the design: a spec's `draft` becomes `ready`, and the planner
 *   takes it from there;
 * - request changes: a change waiting for review goes back to
 *   `changes-requested`, with the person's note saying what to change;
 * - unblock: a `blocked` change returns to `draft` for its owner.
 */
import { parseMrStatus, STATUS, type MrStatus } from "../../src/gitlab/labels.ts";

export const TASK_ACTIONS = [
  "approve-design",
  "request-changes",
  "unblock",
  "merge",
  "stop",
] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export function isTaskAction(value: unknown): value is TaskAction {
  return typeof value === "string" &&
    (TASK_ACTIONS as readonly string[]).includes(value);
}

const STATUS_MOVES: Partial<Record<TaskAction, { from: MrStatus; to: MrStatus }>> = {
  "approve-design": { from: STATUS.draft, to: STATUS.ready },
  "request-changes": { from: STATUS.readyForReview, to: STATUS.changesRequested },
  unblock: { from: STATUS.blocked, to: STATUS.draft },
};

export type StatusPlan =
  | { ok: true; from: MrStatus; to: MrStatus; labels: string[] }
  | { ok: false; error: string };

/** The label list after a status action, or why it does not apply. */
export function planStatusAction(
  action: TaskAction,
  labels: readonly string[],
): StatusPlan {
  const move = STATUS_MOVES[action];
  if (!move) return { ok: false, error: `${action} is not a status action` };
  const current = parseMrStatus([...labels]);
  if (current !== move.from) {
    return {
      ok: false,
      error: `${action} needs ${move.from}; the task is ${current ?? "unlabelled"}`,
    };
  }
  return {
    ok: true,
    from: move.from,
    to: move.to,
    labels: [...labels.filter((label) => label !== move.from), move.to],
  };
}

/** Which actions a task in this state offers, for the screen's buttons. */
export function availableActions(task: {
  labels: readonly string[];
  state: string;
  hasSession: boolean;
}): TaskAction[] {
  if (task.state !== "open") return [];
  const out: TaskAction[] = [];
  for (const action of ["approve-design", "request-changes", "unblock"] as const) {
    if (planStatusAction(action, task.labels).ok) out.push(action);
  }
  out.push("merge");
  if (task.hasSession) out.push("stop");
  return out;
}
