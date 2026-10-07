import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  type AgentRole,
  type MrStatus,
  parseMrStatus,
  STATUS,
} from "../gitlab/labels.ts";
import {
  canTransition,
  sideEffectsFor,
  transitionsForRole,
} from "../gitlab/status-machine.ts";
import {
  countReviewTestRounds,
  MAX_REVIEW_TEST_ROUNDS,
  shouldBlockForBudget,
} from "../gitlab/mr-history.ts";
import {
  BudgetExceededError,
  InvalidTransitionError,
  type ToolContext,
} from "./types.ts";

const ROUND_STARTING: ReadonlySet<MrStatus> = new Set([
  STATUS.readyForReview,
  STATUS.changesRequested,
  STATUS.testing,
  STATUS.approved,
  STATUS.deployApproved,
]);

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

function allowedTargets(role: AgentRole): MrStatus[] {
  return [...new Set(transitionsForRole(role).map((t) => t.to))];
}

/**
 * Role-scoped setStatus tool: description and input enum list only legal targets.
 * Validates (from→to) for the role, enforces round budget, then applyStatusChange
 * (labels + side effects) in one call.
 */
export function createSetStatusTool(role: AgentRole, ctx: ToolContext) {
  const targets = allowedTargets(role);
  if (targets.length === 0) {
    throw new Error(`Role ${role} has no status transitions`);
  }

  const toSchema = v.picklist(targets as [MrStatus, ...MrStatus[]]);

  return defineTool({
    name: "mr_set_status",
    description: describeTransitions(role),
    input: v.object({ to: toSchema }),
    durable: true,
    async run({ data, step }) {
      const labels = await step.do("labels", () => ctx.getCurrentLabels());
      const from = parseMrStatus(labels);
      if (!from) {
        throw new Error("MR has no recognizable status::* label");
      }
      const to = data.to as MrStatus;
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
      return {
        output: { from, to, sideEffects },
      };
    },
  });
}

export function setStatusToolDescription(role: AgentRole): string {
  return describeTransitions(role);
}
