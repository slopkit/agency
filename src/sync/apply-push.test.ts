import { describe, expect, it, vi } from "vitest";
import { applyPushSync } from "./apply-push.ts";

describe("applyPushSync", () => {
  it("updates MRs and issues that already have iids", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const updateIssue = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [
        {
          path: ".slopkit/specs/demo/SPEC.md",
          frontmatter: { title: "Demo Spec", mr_iid: 1 },
          body: "Spec body\n",
        },
        {
          path: ".slopkit/plans/epics/E-001/EPIC.md",
          frontmatter: { title: "Epic", gitlab_iid: 9 },
          body: "Epic body\n",
        },
        {
          path: ".slopkit/plans/orphan.md",
          frontmatter: { title: "No ids" },
          body: "skip me\n",
        },
      ],
      { updateMergeRequest, updateIssue },
    );
    expect(updateMergeRequest).toHaveBeenCalledWith(1, {
      title: "Demo Spec",
      description: "Spec body\n",
    });
    expect(updateIssue).toHaveBeenCalledWith(9, {
      title: "Epic",
      description: "Epic body\n",
    });
    expect(result).toEqual({
      updated: [
        { path: ".slopkit/specs/demo/SPEC.md", kind: "mr", iid: 1 },
        { path: ".slopkit/plans/epics/E-001/EPIC.md", kind: "issue", iid: 9 },
      ],
      skipped: [".slopkit/plans/orphan.md"],
    });
  });
});
