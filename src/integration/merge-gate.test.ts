import { describe, expect, it } from "vitest";
import {
  approvalNeedsHumanActor,
  describeBlockers,
  mergeGateBlockers,
  mergeRoute,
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

describe("approvalNeedsHumanActor", () => {
  it("accepts a person's username", () => {
    expect(approvalNeedsHumanActor("wsosnowski")).toBe(false);
  });

  it("rejects kit agents, bot users, and a missing actor", () => {
    expect(approvalNeedsHumanActor("kit-developer")).toBe(true);
    expect(approvalNeedsHumanActor("group_365_bot_adc854572d23727bcd9cc265ef512615")).toBe(true);
    expect(approvalNeedsHumanActor("project_123_bot")).toBe(true);
    expect(approvalNeedsHumanActor(undefined)).toBe(true);
  });
});

describe("mergeRoute", () => {
  it("spells the route for the check detail", () => {
    expect(mergeRoute("issued-approval")).toBe("route=issued-approval");
    expect(mergeRoute("skipped")).toBe("route=skipped");
  });
});
