import { describe, expect, it } from "vitest";
import { HUMAN, STATUS } from "./labels.ts";
import {
  countReviewTestRounds,
  type LabelEvent,
  MAX_REVIEW_TEST_ROUNDS,
  isRoundBudgetExhausted,
} from "./mr-history.ts";
import { ROUND_STATUSES } from "./status-machine.ts";

function add(label: string, createdAt: string): LabelEvent {
  return { action: "add", label, createdAt };
}

describe("countReviewTestRounds", () => {
  it("counts from the beginning when never blocked", () => {
    const events = [
      add(STATUS.changesRequested, "2026-01-01T00:00:00Z"),
      add(STATUS.approved, "2026-01-02T00:00:00Z"),
      add(STATUS.deployApproved, "2026-01-03T00:00:00Z"),
    ];
    expect(countReviewTestRounds(events).rounds).toBe(3);
  });

  it("resets the window after the latest blocked", () => {
    const events = [
      add(STATUS.approved, "2026-01-01T00:00:00Z"),
      add(STATUS.changesRequested, "2026-01-02T00:00:00Z"),
      add(STATUS.blocked, "2026-01-03T00:00:00Z"),
      add(STATUS.changesRequested, "2026-01-04T00:00:00Z"),
    ];
    const result = countReviewTestRounds(events);
    expect(result.windowStart).toBe("2026-01-03T00:00:00Z");
    expect(result.rounds).toBe(1);
  });

  it("resets the window after a human answers a question", () => {
    const events = [
      add(STATUS.approved, "2026-01-01T00:00:00Z"),
      add(STATUS.changesRequested, "2026-01-02T00:00:00Z"),
      add(HUMAN.question, "2026-01-03T00:00:00Z"),
      {
        action: "remove" as const,
        label: HUMAN.question,
        createdAt: "2026-01-04T00:00:00Z",
      },
      add(STATUS.changesRequested, "2026-01-05T00:00:00Z"),
    ];
    const result = countReviewTestRounds(events);
    expect(result.windowStart).toBe("2026-01-04T00:00:00Z");
    expect(result.rounds).toBe(1);
  });

  it("isRoundBudgetExhausted at max rounds without deploy-approved", () => {
    const events: LabelEvent[] = [];
    for (let i = 0; i < MAX_REVIEW_TEST_ROUNDS; i++) {
      events.push(add(STATUS.changesRequested, `2026-01-0${i + 1}T00:00:00Z`));
    }
    expect(isRoundBudgetExhausted(events, [STATUS.changesRequested])).toBe(true);
  });

  it("does not block when deploy-approved is present", () => {
    const events: LabelEvent[] = [];
    for (let i = 0; i < MAX_REVIEW_TEST_ROUNDS; i++) {
      events.push(add(STATUS.changesRequested, `2026-01-0${i + 1}T00:00:00Z`));
    }
    expect(isRoundBudgetExhausted(events, [STATUS.deployApproved])).toBe(false);
  });

  it("counts every gated status, so no gate is free", () => {
    // The gate and the counter used to be two lists: `approved` and
    // `deploy-approved` were gated but never counted.
    for (const label of ROUND_STATUSES) {
      expect(countReviewTestRounds([add(label, "2026-01-01T00:00:00Z")]).rounds)
        .toBe(1);
    }
  });
});
