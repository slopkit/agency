import { describe, expect, it } from "vitest";
import {
  describeBlockers,
  hasHumanApprover,
  mergeGateBlockers,
  mergeRoute,
  namesHumanApprovalRefusal,
} from "./merge-gate.ts";

describe("mergeGateBlockers", () => {
  it("names the identity that cannot create human::approved", () => {
    const blockers = mergeGateBlockers({
      approvalsRequired: "none",
      humanApprovalPossible: false,
      settingsReadable: true,
    });
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toContain("human::approved cannot exist here");
    expect(blockers[0]).toContain("person");
  });

  it("blocks nothing when the approval is possible and settings are readable", () => {
    expect(
      mergeGateBlockers({
        approvalsRequired: 1,
        humanApprovalPossible: true,
        settingsReadable: true,
      }),
    ).toEqual([]);
  });

  it("names unreadable merge settings", () => {
    const blockers = mergeGateBlockers({
      approvalsRequired: 1,
      humanApprovalPossible: true,
      settingsReadable: false,
    });
    expect(blockers).toEqual(["project merge settings could not be read"]);
  });

  it("reports both blockers together, stdout order stable", () => {
    expect(
      describeBlockers(
        mergeGateBlockers({
          approvalsRequired: "unknown",
          humanApprovalPossible: false,
          settingsReadable: false,
        }),
      ),
    ).toBe(
      "human::approved cannot exist here: the relay mirrors it only from an " +
        "approval cast by a person, and this is a test-* project; " +
        "project merge settings could not be read",
    );
  });

  it("treats unknown approvals as not a blocker — a 404 is not a no", () => {
    expect(
      mergeGateBlockers({
        approvalsRequired: "unknown",
        humanApprovalPossible: true,
        settingsReadable: true,
      }),
    ).toEqual([]);
  });
});

describe("hasHumanApprover", () => {
  it("accepts an approval a person cast", () => {
    expect(hasHumanApprover(["wsosnowski"])).toBe(true);
  });

  it("refuses an approval only kit agents and bots cast", () => {
    expect(hasHumanApprover([])).toBe(false);
    expect(hasHumanApprover(["kit-developer"])).toBe(false);
    expect(
      hasHumanApprover(["group_365_bot_adc854572d23727bcd9cc265ef512615"]),
    ).toBe(false);
    expect(hasHumanApprover(["project_123_bot", "kit-tester"])).toBe(false);
  });

  it("accepts a mixed list: one person is enough", () => {
    expect(hasHumanApprover(["kit-developer", "wsosnowski"])).toBe(true);
  });
});

describe("namesHumanApprovalRefusal", () => {
  // The three bodies a developer actually wrote, from jobs 79927/79955/79990
  // and the MR note quoted in the spec.
  it("recognises the paraphrase a developer writes for the refusal", () => {
    expect(
      namesHumanApprovalRefusal(
        "Merge blocked: human::approved is missing, and only a human can take it.",
      ),
    ).toBe(true);
  });

  it("recognises the tool's own approve-the-MR wording echoed back", () => {
    expect(
      namesHumanApprovalRefusal(
        "I can't merge: approve the MR in GitLab (writes human::approved), or reach status::deploy-approved.",
      ),
    ).toBe(true);
  });

  it("recognises the identifier when the developer does quote it", () => {
    expect(
      namesHumanApprovalRefusal("mr_merge answered not_human_approved."),
    ).toBe(true);
  });

  it("does not read a push note as the answer", () => {
    expect(namesHumanApprovalRefusal("Implemented and pushed.")).toBe(false);
    expect(
      namesHumanApprovalRefusal(
        "Correction to my previous note: the fix is on the branch.",
      ),
    ).toBe(false);
  });

  it("treats a missing body as no refusal", () => {
    expect(namesHumanApprovalRefusal(undefined)).toBe(false);
    expect(namesHumanApprovalRefusal("")).toBe(false);
  });
});

describe("mergeRoute", () => {
  it("spells the route for the check detail", () => {
    expect(mergeRoute("issued-approval")).toBe("route=issued-approval");
    expect(mergeRoute("skipped")).toBe("route=skipped");
  });
});
