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
  KIT,
  parseMrStatus,
  STATUS,
} from "../../gitlab/labels.ts";
import {
  canTransition,
  ROUND_STATUSES,
  sideEffectsFor,
  transitionsForRole,
} from "../../gitlab/status-machine.ts";
import {
  countReviewTestRounds,
  isRoundBudgetExhausted,
} from "../../gitlab/mr-history.ts";
import type { StepRunner } from "../step.ts";
import { assertAllowed } from "./acl.ts";
import { blockedHandoff, type HeldHandoff } from "./blocked-handoff.ts";
import { linksOf } from "./links.ts";
import {
  BudgetExceededError,
  InvalidTransitionError,
  type StatusMovedOn,
  type ToolContext,
} from "../types.ts";

const ROUND_STARTING: ReadonlySet<MrStatus> = new Set(ROUND_STATUSES);

export type SetStatusOutput = {
  from: MrStatus;
  to: MrStatus;
  /** Empty when `movedOn` is set: nothing was written. */
  sideEffects: string[];
  /** The MR had already left `from`, so its newer status was kept. */
  movedOn?: StatusMovedOn & { detail: string };
  /** Set when the `draft → ready` handoff stayed at draft. */
  held?: HeldHandoff;
  /** The merge request's page. */
  webUrl?: string;
};

async function withMrUrl(ctx: ToolContext, out: SetStatusOutput): Promise<SetStatusOutput> {
  const links = ctx.mrIid > 0 ? await linksOf(ctx) : null;
  return links ? { ...out, webUrl: links.change(ctx.mrIid) } : out;
}

/** How often the MR has been given a status, or null when the forge cannot say. */
async function timesSet(ctx: ToolContext, status: MrStatus): Promise<number | null> {
  try {
    const events = await ctx.getLabelEvents();
    return events.filter((e) => e.action === "add" && e.label === status).length;
  } catch {
    return null;
  }
}

/**
 * Whether this call's own write already landed and a peer answered it.
 *
 * The labels alone cannot tell "still at `from`" from "sent back to `from`": a
 * reviewer returns ready-for-review to changes-requested in one move, and a
 * replay would then take that verdict back. An `add` of `to` that was not there
 * when the call began can tell. It counts `to`, not `from`: the `add` of `from`
 * may be seconds old, and a forge that lists it late would look like a move.
 */
async function answeredSince(
  ctx: ToolContext,
  to: MrStatus,
  before: number | null,
): Promise<StatusMovedOn | null> {
  if (before === null) return null;
  const now = await timesSet(ctx, to);
  if (now === null || now <= before) return null;
  const current = parseMrStatus(await ctx.getCurrentLabels());
  return current && current !== to ? { current } : null;
}

/** Write the status in one durable step and report what the MR ended up with. */
async function writeStatus(
  ctx: ToolContext,
  from: MrStatus,
  to: MrStatus,
  step: StepRunner,
  answered: () => Promise<StatusMovedOn | null> = () => Promise.resolve(null),
): Promise<SetStatusOutput> {
  const sideEffects = [...sideEffectsFor(from, to)];
  const movedOn = await step.do("status", async () =>
    // Flue durable steps reject undefined; return a recorded value.
    (await answered()) ??
      (await ctx.applyStatusChange({ from, to, sideEffects })) ?? null
  );
  if (!movedOn) return await withMrUrl(ctx, { from, to, sideEffects });
  return await withMrUrl(ctx, {
    from,
    to,
    sideEffects: [],
    movedOn: {
      ...movedOn,
      detail:
        `The merge request is at ${movedOn.current ?? "no status"} now, so nothing was written. ` +
        `It moved on after this call read ${from}. Leave it there unless a person asks you for ${to}.`,
    },
  });
}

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
    `Passing any other target is rejected. Draft/undraft and the changes-requested note are applied automatically as side effects — do not call separate tools for them. \`status::blocked\` is a human's stop, not an agent's: to ask a human, call \`mr_ask_human\`.`,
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
  "budget applies. Draft/undraft and the changes-requested note are applied",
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
  // A `kit::docs` MR is already documentation. Sending it through the
  // documenting step would have the documenter document the documentation, so
  // the exemption is enforced here rather than left to the prompt.
  if (to === STATUS.documenting && labels.includes(KIT.docs)) {
    throw new InvalidTransitionError(role, from, to);
  }
  // The inverse hole: a task MR cannot reach `deploy-approved` from the tester.
  // It walks `testing-done → documenting → documented` and the reviewer closes
  // it, so the merge gate cannot be reached while the documentation step was
  // skipped. The lanes that carry no documentation step — a `kit::docs` MR, the
  // janitor's `kit::refactor`, a guardian spec, a plan — keep the tester's
  // verdict.
  if (
    role === "tester" && to === STATUS.deployApproved &&
    labels.includes(KIT.task)
  ) {
    throw new InvalidTransitionError(role, from, to);
  }

  // Every agent handoff from draft to ready reads the task plan's blockers
  // before writing the status. A hold returns a result instead of throwing, so
  // the agent stops without retrying or asking a person.
  if (from === STATUS.draft && to === STATUS.ready) {
    const held = await blockedHandoff(ctx, labels, step);
    if (held) {
      return await withMrUrl(ctx, {
        from,
        to: from,
        sideEffects: [],
        held,
      });
    }
  }

  if (ROUND_STARTING.has(to)) {
    const events = await step.do("events", () => ctx.getLabelEvents());
    if (isRoundBudgetExhausted(events, labels)) {
      const { rounds } = countReviewTestRounds(events);
      throw new BudgetExceededError(rounds);
    }
  }

  const before = await step.do("times-set", () => timesSet(ctx, to));
  return await writeStatus(ctx, from, to, step, () => answeredSince(ctx, to, before));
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
  return await writeStatus(ctx, from, to, step);
}
