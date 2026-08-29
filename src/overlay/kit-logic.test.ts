import { describe, expect, it } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import {
  humanActions,
  isAgentJobName,
  parsePageContext,
  parseStatus,
} from "./kit-logic.ts";

describe("parseStatus", () => {
  it("picks the status::* label", () => {
    expect(parseStatus(["kit::task", "status::draft", "backend"])).toBe(
      STATUS.draft,
    );
  });

  it("returns null when none", () => {
    expect(parseStatus(["kit::task"])).toBeNull();
  });
});

describe("parsePageContext", () => {
  it("reads merge request iid", () => {
    const ctx = parsePageContext(
      "/dev-agency/app/-/merge_requests/42/diffs",
      "12",
    );
    expect(ctx).toEqual({
      kind: "merge_request",
      projectId: "12",
      iid: 42,
    });
  });

  it("reads issue iid", () => {
    const ctx = parsePageContext("/dev-agency/app/-/issues/7", "12");
    expect(ctx.kind).toBe("issue");
    expect(ctx.iid).toBe(7);
  });
});

describe("humanActions", () => {
  it("lets a human approve a draft design", () => {
    const ids = humanActions(STATUS.draft).map((a) => a.id);
    expect(ids).toContain("approve-design");
    expect(ids).toContain("request-changes");
  });

  it("exposes review approve on ready-for-review", () => {
    const approve = humanActions(STATUS.readyForReview).find(
      (a) => a.id === "approve-review",
    );
    expect(approve?.callApproveApi).toBe(true);
    expect(approve?.add).toContain(STATUS.approved);
  });

  it("only unblocks from blocked", () => {
    expect(humanActions(STATUS.blocked).map((a) => a.id)).toEqual(["unblock"]);
    expect(humanActions(STATUS.inProgress)).toEqual([]);
  });
});

describe("isAgentJobName", () => {
  it("matches kit:agent:* jobs", () => {
    expect(isAgentJobName("kit:agent:developer")).toBe(true);
    expect(isAgentJobName("test-node")).toBe(false);
  });
});
