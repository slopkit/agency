import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import {
  humanActions,
  isAgentJobName,
  leaveDiffsLayout,
  parsePageContext,
  parseStatus,
} from "./kit-logic.ts";

const overlayViews = join(
  import.meta.dirname,
  "../../gitlab-overlay/overlay/app/views",
);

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

describe("Agents tab overlay", () => {
  it("does not impersonate GitLab reports tabvue", () => {
    const tab = readFileSync(
      join(overlayViews, "projects/merge_requests/_reports_tab.html.haml"),
      "utf8",
    )
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("-#"))
      .join("\n");
    expect(tab).not.toMatch(/tabvue/);
    expect(tab).not.toMatch(/action:\s*["']reports["']/);
    expect(tab).not.toMatch(/href:\s*["']#reports["']/);
    expect(tab).toMatch(/js-kit-agents-tab/);
    expect(tab).toMatch(/#kit-agents/);
  });

  it("does not mount the pane as GitLab #reports", () => {
    const pane = readFileSync(
      join(
        overlayViews,
        "projects/merge_requests/_reports_tab_pane.html.haml",
      ),
      "utf8",
    );
    expect(pane).not.toMatch(/id:\s*["']reports["']/);
    expect(pane).toMatch(/kit-agents/);
  });
});

describe("leaveDiffsLayout", () => {
  it("resets GitLab diffs chrome the same way tabvue does", () => {
    const calls: string[] = [];
    const mrTabs = {
      resetViewContainer: () => calls.push("reset"),
      rapidDiffsApp: { hide: () => calls.push("hide") },
      rapidDiffsToggle: {
        classList: { add: (name: string) => calls.push(`toggle:${name}`) },
      },
      eventHub: {
        $emit: (event: string, action: string) =>
          calls.push(`${event}:${action}`),
      },
    };
    leaveDiffsLayout(mrTabs);
    expect(mrTabs).toMatchObject({
      currentTab: "kit-agents",
      currentAction: "kit-agents",
    });
    expect(calls).toEqual([
      "reset",
      "hide",
      "toggle:!gl-hidden",
      "MergeRequestTabChange:kit-agents",
    ]);
  });

  it("no-ops without mrTabs", () => {
    expect(() => leaveDiffsLayout(undefined)).not.toThrow();
  });
});
