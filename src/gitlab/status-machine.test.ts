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

  it("lets the planner hand off only from draft, never back into ready", () => {
    // A planner woken on an MR a later lane already advanced has nothing to add
    // to the status, and the state machine is the guard: it has no edge back to
    // `status::ready`, so a re-run cannot pull a claimed MR out of the lane.
    expect(canTransition("planner", STATUS.draft, STATUS.ready)).toBe(true);
    for (
      const from of [
        STATUS.ready,
        STATUS.inProgress,
        STATUS.readyForReview,
        STATUS.changesRequested,
        STATUS.testing,
        STATUS.approved,
        STATUS.deployApproved,
      ] as const
    ) {
      expect(canTransition("planner", from, STATUS.ready)).toBe(false);
    }
  });

  it("walks the documentation step between testing and the final approval", () => {
    expect(canTransition("tester", STATUS.testing, STATUS.testingDone)).toBe(true);
    expect(canTransition("documenter", STATUS.testingDone, STATUS.documenting))
      .toBe(true);
    expect(canTransition("documenter", STATUS.documenting, STATUS.documented))
      .toBe(true);
    expect(canTransition("reviewer", STATUS.documented, STATUS.deployApproved))
      .toBe(true);
    expect(canTransition("reviewer", STATUS.documented, STATUS.changesRequested))
      .toBe(true);
    // A rejected docs pass comes back to the documenter, not to the reviewer's
    // ready-for-review step.
    expect(canTransition("documenter", STATUS.changesRequested, STATUS.documenting))
      .toBe(true);
    // Nobody else may walk the step.
    expect(canTransition("developer", STATUS.testingDone, STATUS.documenting))
      .toBe(false);
    expect(canTransition("tester", STATUS.documented, STATUS.deployApproved))
      .toBe(false);
    expect(canTransition("documenter", STATUS.documented, STATUS.deployApproved))
      .toBe(false);
  });

  it("marks the documented label as a side effect of finishing the step", () => {
    expect(sideEffectsFor(STATUS.documenting, STATUS.documented)).toEqual([
      "mark_documented",
    ]);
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
