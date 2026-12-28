// Limits on one agent run (one Flue submission: a wake and the work it does).
//
// Time: Flue ends a submission after `durability.timeoutMs`, one hour by
// default. Developer runs were cut off in the middle of long builds at that
// hour, with nothing pushed or posted, so every role sets three hours.
//
// Cost: Flue has no spending limit. Each model call's `turn` event carries the
// call's usage, priced from the model's rate table (`layers/agency`), so this
// observer adds up a submission's calls and aborts the instance's work once the
// total reaches the limit. Compaction calls and delegated task sessions report
// under the same submission and count too.
//
// The total lives in this process. A run that a restart interrupts is resumed
// by Flue as the same submission in a new process, which counts from $0 again,
// so `maxAttempts` bounds that: a run spends at most the limit per attempt.
import { type Agent, init, observe } from "@flue/runtime";

export const RUN_TIMEOUT_MS = 3 * 60 * 60 * 1000;
export const RUN_COST_LIMIT_USD = 1;
export const RUN_MAX_ATTEMPTS = 3;

/** The `durability` static every role agent sets. */
export const roleDurability = {
  timeoutMs: RUN_TIMEOUT_MS,
  maxAttempts: RUN_MAX_ATTEMPTS,
} as const;

type TurnEvent = {
  type?: unknown;
  submissionId?: unknown;
  instanceId?: unknown;
  agentName?: unknown;
  response?: { usage?: { cost?: { total?: unknown } } };
};

export type CostLimitHit = {
  instanceId: string;
  submissionId: string;
  spentUsd: number;
  limitUsd: number;
};

/** The priced cost of one model call, or 0 when the event is not a priced call. */
export function turnCostUsd(event: TurnEvent): number {
  if (event?.type !== "turn") return 0;
  const total = event.response?.usage?.cost?.total;
  return typeof total === "number" && Number.isFinite(total) && total > 0 ? total : 0;
}

/**
 * An `observe()` subscriber that sums each submission's model-call cost and
 * calls `onLimit` once, on the call that brings the total to `limitUsd`.
 * Only the newest `maxTracked` submissions are kept.
 */
export function createRunCostLimit(opts: {
  limitUsd: number;
  onLimit: (hit: CostLimitHit) => void;
  agentName?: string;
  maxTracked?: number;
}): (event: TurnEvent) => void {
  const { limitUsd, onLimit, agentName, maxTracked = 64 } = opts;
  const spent = new Map<string, number>();
  const stopped = new Set<string>();
  return (event) => {
    const cost = turnCostUsd(event);
    if (cost === 0) return;
    if (agentName && event.agentName !== undefined && event.agentName !== agentName) return;
    const submissionId = event.submissionId;
    const instanceId = event.instanceId;
    if (typeof submissionId !== "string" || !submissionId) return;
    if (stopped.has(submissionId)) return;
    const total = (spent.get(submissionId) ?? 0) + cost;
    spent.delete(submissionId);
    spent.set(submissionId, total);
    while (spent.size > maxTracked) {
      const oldest = spent.keys().next().value as string;
      spent.delete(oldest);
      stopped.delete(oldest);
    }
    if (total < limitUsd || typeof instanceId !== "string" || !instanceId) return;
    stopped.add(submissionId);
    onLimit({ instanceId, submissionId, spentUsd: total, limitUsd });
  };
}

const limited = new WeakSet<object>();

/**
 * Stop `agent`'s run when it has spent `RUN_COST_LIMIT_USD`. Call once at the
 * role module's top level, beside the statics. The abort is Flue's durable one
 * for the whole instance: the running submission and any wake queued behind it
 * settle `aborted`, and whatever the agent already pushed or posted stays.
 */
export function limitRunCost(agent: Agent, limitUsd: number = RUN_COST_LIMIT_USD): void {
  if (limited.has(agent)) return;
  limited.add(agent);
  observe(
    createRunCostLimit({
      limitUsd,
      agentName: agent.agentName,
      onLimit(hit) {
        console.error(
          `[agency] run cost limit: submission ${hit.submissionId} spent $${hit.spentUsd.toFixed(2)} of $${hit.limitUsd.toFixed(2)}; aborting`,
        );
        init(agent, { id: hit.instanceId })
          .abort()
          .catch((error: unknown) => {
            console.error(`[agency] run cost limit: abort failed: ${String(error)}`);
          });
      },
    }),
  );
}
