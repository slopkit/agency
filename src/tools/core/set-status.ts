/**
 * Flue-free set-status bodies.
 *
 * `setStatus` is the role-scoped state-machine path used by the eight Flue MR
 * roles. `setStatusAny` is the operator's: no `canTransition`, no round
 * budget, same side-effect table. Nothing here may import `@flue/runtime`.
 */
import {
  type AgentRole,
  type MrStatus,
  parseMrStatus,
  STATUS,
} from "../../gitlab/labels.ts";
import {
  canTransition,
  sideEffectsFor,
  transitionsForRole,
} from "../../gitlab/status-machine.ts";
import {
  countReviewTestRounds,
  MAX_REVIEW_TEST_ROUNDS,
  shouldBlockForBudget,
} from "../../gitlab/mr-history.ts";
import type { StepRunner } from "../step.ts";
import { assertAllowed } from "./acl.ts";
import {
  BudgetExceededError,
  InvalidTransitionError,
  type ToolContext,
} from "../types.ts";

const ROUND_STARTING: ReadonlySet<MrStatus> = new Set([
  STATUS.readyForReview,
  STATUS.changesRequested,
  STATUS.testing,
  STATUS.approved,
  STATUS.deployApproved,
]);

export type SetStatusOutput = {
  from: MrStatus;
  to: MrStatus;
  sideEffects: string[];
};

function describeTransitions(role: AgentRole): string {
  const lines = transitionsForRole(role).map((t) => {
    const effects = t.sideEffects.length
      ? ` [side effects: ${t.sideEffects.join(", ")}]`
      : "";
    return `- ${t.from} → ${t.to}${effects}`;
  });
  return [
    `Update this merge request status. You may only use these transitions:`,
    ...lines,
    `Passing any other target is rejected. Draft/undraft and GitLab approve/request-changes are applied automatically as side effects — do not call separate tools for them.`,
  ].join("\n");
}

export function allowedTargets(role: AgentRole): MrStatus[] {
  return [...new Set(transitionsForRole(role).map((t) => t.to))];
}

export function setStatusToolDescription(role: AgentRole): string {
  return describeTransitions(role);
}

/** Every `status::*` value, in label order — the operator's picklist. */
export function allStatusTargets(): MrStatus[] {
  return Object.values(STATUS);
}

export const OPERATOR_SET_STATUS_DESCRIPTION = [
  "Set this merge request to any status. The operator's authority is its token,",
  "not a state-machine edge, so no transition check and no review/test round",
  "budget applies. Draft/undraft and GitLab approve/request-changes are applied",
  "automatically as side effects. Say so in a note when you set a status on",
  "another agent's behalf.",
].join(" ");

/**
 * Role-scoped setStatus body: validates (from→to) for the role, enforces the
 * round budget, then applies labels + side effects in one call.
 */
export async function setStatus(
  role: AgentRole,
  ctx: ToolContext,
  data: { to: MrStatus },
  step: StepRunner,
): Promise<SetStatusOutput> {
  assertAllowed(ctx, "mr.setStatus");
  const labels = await step.do("labels", () => ctx.getCurrentLabels());
  const from = parseMrStatus(labels);
  if (!from) {
    throw new Error("MR has no recognizable status::* label");
  }
  const to = data.to;
  if (!canTransition(role, from, to)) {
    throw new InvalidTransitionError(role, from, to);
  }

  if (ROUND_STARTING.has(to) || to === STATUS.blocked) {
    const events = await step.do("events", () => ctx.getLabelEvents());
    if (shouldBlockForBudget(events, labels) && to !== STATUS.blocked) {
      const { rounds } = countReviewTestRounds(events);
      throw new BudgetExceededError(rounds);
    }
    if (
      to !== STATUS.blocked &&
      countReviewTestRounds(events).rounds >= MAX_REVIEW_TEST_ROUNDS &&
      !labels.includes(STATUS.deployApproved)
    ) {
      throw new BudgetExceededError(MAX_REVIEW_TEST_ROUNDS);
    }
  }

  const sideEffects = [...sideEffectsFor(from, to)];
  await step.do("status", async () => {
    await ctx.applyStatusChange({ from, to, sideEffects });
    // Flue durable steps reject undefined; return a recorded value.
    return null;
  });
  return { from, to, sideEffects };
}

/**
 * Operator setStatus body: any `STATUS` target, no `canTransition`, no round
 * budget. `from` still comes from a recognizable `status::*` label because
 * `applyStatusChange` is a read-modify-write on the fetched MR. The side-effect
 * table is the same, so undraft/approve/GitLab-approve still fire.
 */
export async function setStatusAny(
  ctx: ToolContext,
  data: { to: MrStatus },
  step: StepRunner,
): Promise<SetStatusOutput> {
  assertAllowed(ctx, "mr.setStatus");
  const labels = await step.do("labels", () => ctx.getCurrentLabels());
  const from = parseMrStatus(labels);
  if (!from) {
    throw new Error("MR has no recognizable status::* label");
  }
  const to = data.to;
  const sideEffects = [...sideEffectsFor(from, to)];
  await step.do("status", async () => {
    await ctx.applyStatusChange({ from, to, sideEffects });
    // Flue durable steps reject undefined; return a recorded value.
    return null;
  });
  return { from, to, sideEffects };
}
