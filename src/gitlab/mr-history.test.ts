import { describe, expect, it } from "vitest";
import { STATUS } from "./labels.ts";
import {
  countReviewTestRounds,
  type LabelEvent,
  MAX_REVIEW_TEST_ROUNDS,
  shouldBlockForBudget,
} from "./mr-history.ts";

function add(label: string, createdAt: string): LabelEvent {
  return { action: "add", label, createdAt };
}

describe("countReviewTestRounds", () => {
  it("counts from the beginning when never blocked", () => {
    const events = [
      add(STATUS.readyForReview, "2026-01-01T00:00:00Z"),
      add(STATUS.changesRequested, "2026-01-02T00:00:00Z"),
      add(STATUS.testing, "2026-01-03T00:00:00Z"),
    ];
    expect(countReviewTestRounds(events).rounds).toBe(3);
  });

  it("resets the window after the latest blocked", () => {
    const events = [
      add(STATUS.readyForReview, "2026-01-01T00:00:00Z"),
      add(STATUS.testing, "2026-01-02T00:00:00Z"),
      add(STATUS.blocked, "2026-01-03T00:00:00Z"),
      add(STATUS.readyForReview, "2026-01-04T00:00:00Z"),
    ];
    const result = countReviewTestRounds(events);
    expect(result.windowStart).toBe("2026-01-03T00:00:00Z");
    expect(result.rounds).toBe(1);
  });

  it("shouldBlockForBudget at max rounds without deploy-approved", () => {
    const events: LabelEvent[] = [];
    for (let i = 0; i < MAX_REVIEW_TEST_ROUNDS; i++) {
      events.push(add(STATUS.readyForReview, `2026-01-0${i + 1}T00:00:00Z`));
    }
    expect(shouldBlockForBudget(events, [STATUS.readyForReview])).toBe(true);
  });

  it("does not block when deploy-approved is present", () => {
    const events: LabelEvent[] = [];
    for (let i = 0; i < MAX_REVIEW_TEST_ROUNDS; i++) {
      events.push(add(STATUS.readyForReview, `2026-01-0${i + 1}T00:00:00Z`));
    }
    expect(shouldBlockForBudget(events, [STATUS.deployApproved])).toBe(false);
  });
});
