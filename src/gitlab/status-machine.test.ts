import { describe, expect, it } from "vitest";
import { STATUS } from "./labels.ts";
import {
  canTransition,
  sideEffectsFor,
  STATUS_TRANSITIONS,
  transitionsForRole,
  transitionsFrom,
} from "./status-machine.ts";

describe("status machine", () => {
  it("allows reviewer ready-for-review → approved without touching GitLab approval", () => {
    expect(canTransition("reviewer", STATUS.readyForReview, STATUS.approved))
      .toBe(true);
    // Only a human approves in GitLab; the reviewer's approval is a signal.
    expect(sideEffectsFor(STATUS.readyForReview, STATUS.approved)).toEqual([]);
  });

  it("no transition approves the MR on GitLab", () => {
    for (const transition of STATUS_TRANSITIONS) {
      expect(transition.sideEffects).not.toContain("gitlab_approve");
    }
  });

  it("denies tester → approved", () => {
    expect(canTransition("tester", STATUS.readyForReview, STATUS.approved))
      .toBe(false);
    expect(transitionsForRole("tester").every((t) => t.to !== STATUS.approved))
      .toBe(true);
  });

  it("includes undraft on developer in-progress → ready-for-review", () => {
    expect(canTransition("developer", STATUS.inProgress, STATUS.readyForReview))
      .toBe(true);
    expect(sideEffectsFor(STATUS.inProgress, STATUS.readyForReview)).toEqual([
      "undraft",
    ]);
  });

  it("lists developer exits from changes-requested", () => {
    const next = transitionsFrom("developer", STATUS.changesRequested).map((
      t,
    ) => t.to);
    expect(next).toContain(STATUS.inProgress);
    expect(next).toContain(STATUS.readyForReview);
  });

  it("lists janitor exits from changes-requested", () => {
    expect(canTransition("janitor", STATUS.draft, STATUS.ready)).toBe(true);
    expect(
      canTransition("janitor", STATUS.changesRequested, STATUS.inProgress),
    ).toBe(true);
    expect(
      canTransition("janitor", STATUS.changesRequested, STATUS.readyForReview),
    ).toBe(true);
    expect(canTransition("janitor", STATUS.ready, STATUS.inProgress)).toBe(
      true,
    );
    expect(
      canTransition("janitor", STATUS.inProgress, STATUS.readyForReview),
    ).toBe(true);
  });

  it("lets documenter return from changes-requested to ready-for-review", () => {
    expect(
      canTransition("documenter", STATUS.changesRequested, STATUS.readyForReview),
    ).toBe(true);
    expect(
      canTransition("documenter", STATUS.changesRequested, STATUS.inProgress),
    ).toBe(false);
  });

  it("denies any agent leaving blocked", () => {
    for (
      const role of [
        "scaffolder",
        "planner",
        "developer",
        "reviewer",
        "tester",
        "documenter",
        "janitor",
      ] as const
    ) {
      expect(canTransition(role, STATUS.blocked, STATUS.inProgress)).toBe(
        false,
      );
      expect(transitionsFrom(role, STATUS.blocked)).toEqual([]);
    }
  });

  it("keeps blocked a human's state: no agent edge enters or leaves it", () => {
    for (
      const role of [
        "scaffolder",
        "planner",
        "developer",
        "reviewer",
        "tester",
        "documenter",
        "guardian",
        "janitor",
      ] as const
    ) {
      expect(canTransition(role, STATUS.testing, STATUS.blocked)).toBe(false);
      expect(transitionsFrom(role, STATUS.blocked)).toEqual([]);
    }
  });

  it("only guardian and janitor request changes from deploy-approved", () => {
    expect(canTransition("guardian", STATUS.deployApproved, STATUS.changesRequested))
      .toBe(true);
    expect(canTransition("janitor", STATUS.deployApproved, STATUS.changesRequested))
      .toBe(true);
    expect(canTransition("developer", STATUS.deployApproved, STATUS.changesRequested))
      .toBe(false);
    expect(canTransition("tester", STATUS.deployApproved, STATUS.changesRequested))
      .toBe(false);
    expect(sideEffectsFor(STATUS.deployApproved, STATUS.changesRequested)).toContain(
      "note_changes_requested",
    );
  });
});
