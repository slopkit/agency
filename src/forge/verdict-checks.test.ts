import { describe, expect, it } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import { REVIEW_CHECK, TEST_CHECK, verdictCheck } from "./verdict-checks.ts";

describe("verdictCheck", () => {
  it("publishes the reviewer's verdict as agency/review", () => {
    expect(verdictCheck("developer", STATUS.inProgress, STATUS.readyForReview))
      .toMatchObject({ name: REVIEW_CHECK, state: "pending" });
    expect(verdictCheck("reviewer", STATUS.readyForReview, STATUS.approved))
      .toMatchObject({ name: REVIEW_CHECK, state: "success" });
    expect(verdictCheck("reviewer", STATUS.readyForReview, STATUS.changesRequested))
      .toMatchObject({ name: REVIEW_CHECK, state: "failure" });
    expect(verdictCheck("reviewer", STATUS.documented, STATUS.deployApproved))
      .toMatchObject({ name: REVIEW_CHECK, state: "success" });
  });

  it("publishes the tester's verdict as agency/test", () => {
    expect(verdictCheck("tester", STATUS.approved, STATUS.testing))
      .toMatchObject({ name: TEST_CHECK, state: "pending" });
    expect(verdictCheck("tester", STATUS.testing, STATUS.testingDone))
      .toMatchObject({ name: TEST_CHECK, state: "success" });
    expect(verdictCheck("tester", STATUS.testing, STATUS.changesRequested))
      .toMatchObject({ name: TEST_CHECK, state: "failure" });
  });

  it("publishes nothing for other moves", () => {
    expect(verdictCheck("documenter", STATUS.testingDone, STATUS.documenting)).toBeNull();
    expect(verdictCheck("guardian", STATUS.deployApproved, STATUS.changesRequested)).toBeNull();
  });
});
