import { describe, expect, it } from "vitest";
import { KIT, STATUS } from "../gitlab/labels.ts";
import {
  buildDocsReviewMessage,
  buildDocumentStepMessage,
  isDocsOnlyMr,
  stateWakeMessage,
} from "./docs-step-message.ts";

describe("stateWakeMessage", () => {
  it("turns testing-done into the documenter's in-MR turn", () => {
    const message = stateWakeMessage(
      "documenter",
      [KIT.task, STATUS.testingDone],
      21,
    );
    expect(message).toContain("!21");
    expect(message).toContain("persona-documenter");
    expect(message).toContain("Documented-by: bot-documenter");
    expect(message).toContain(STATUS.documented);
    expect(message).toContain("Do not merge this MR");
  });

  it("turns documented into the reviewer's docs pass", () => {
    const message = stateWakeMessage(
      "reviewer",
      [KIT.task, STATUS.documented],
      22,
    );
    expect(message).toContain("review-documentation");
    expect(message).toContain(STATUS.deployApproved);
    expect(message).toContain(STATUS.changesRequested);
    expect(message).toContain("Do not re-review the code");
  });

  it("leaves every other role and status to the generic label message", () => {
    expect(stateWakeMessage("reviewer", [STATUS.readyForReview], 1)).toBeNull();
    expect(stateWakeMessage("documenter", [STATUS.documenting], 1)).toBeNull();
    expect(stateWakeMessage("developer", [STATUS.deployApproved], 1)).toBeNull();
  });

  it("keeps the two prompts distinct, because the turns differ", () => {
    expect(buildDocumentStepMessage({ mrIid: 1, labels: [] })).not.toBe(
      buildDocsReviewMessage({ mrIid: 1 }),
    );
  });
});

describe("isDocsOnlyMr", () => {
  it("recognises the exemption", () => {
    expect(isDocsOnlyMr([KIT.docs, STATUS.approved])).toBe(true);
    expect(isDocsOnlyMr([KIT.task, STATUS.approved])).toBe(false);
  });
});
