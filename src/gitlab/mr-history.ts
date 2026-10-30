import { STATUS } from "./labels.ts";
import { ROUND_STATUSES } from "./status-machine.ts";

export type LabelEvent = {
  action: "add" | "remove";
  label: string;
  createdAt: string;
};

const ROUND_LABELS = new Set<string>(ROUND_STATUSES);

export const MAX_REVIEW_TEST_ROUNDS = 10;

/**
 * Consecutive failed pipelines on one MR before the relay stops re-waking the
 * developer to fix them. The round budget cannot catch this: a pipeline event
 * writes no label, so `countReviewTestRounds` never sees the loop.
 */
export const MAX_CONSECUTIVE_CI_FAILURES = 3;

export function countReviewTestRounds(events: LabelEvent[]): {
  rounds: number;
  windowStart: string | null;
} {
  const sorted = [...events].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  );
  let windowStart: string | null = null;
  for (const event of sorted) {
    if (event.action === "add" && event.label === STATUS.blocked) {
      windowStart = event.createdAt;
    }
  }

  let rounds = 0;
  for (const event of sorted) {
    if (event.action !== "add") continue;
    if (!ROUND_LABELS.has(event.label)) continue;
    if (windowStart !== null && event.createdAt < windowStart) continue;
    rounds++;
  }

  return { rounds, windowStart };
}

export function shouldBlockForBudget(
  events: LabelEvent[],
  currentLabels: string[],
): boolean {
  if (currentLabels.includes(STATUS.deployApproved)) return false;
  const { rounds } = countReviewTestRounds(events);
  return rounds >= MAX_REVIEW_TEST_ROUNDS;
}
