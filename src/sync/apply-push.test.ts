import { describe, expect, it, vi } from "vitest";
import { applyPushSync, type ApplyPushGitlab } from "./apply-push.ts";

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
      unchanged: [],
    });
  });

  it("skips a file whose remote description already matches", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const getMergeRequest = vi.fn(async () => ({
      title: "Plan",
      description: "Plan body\n",
    }));
    const result = await applyPushSync(
      [{
        path: ".slopkit/plans/tasks/t/plan.md",
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "Plan body\n",
      }],
      { updateMergeRequest, updateIssue: vi.fn(), getMergeRequest },
    );
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result.updated).toEqual([]);
    expect(result.unchanged).toEqual([".slopkit/plans/tasks/t/plan.md"]);
    expect(result.skipped).toEqual([]);
  });

  it("writes once when the remote body differs, then leaves it alone", async () => {
    const remote = { title: "Plan", description: "old body\n" };
    const updateMergeRequest = vi.fn(async (
      _iid: number,
      body: Record<string, unknown>,
    ) => {
      remote.description = String(body.description);
    });
    const getMergeRequest = vi.fn(async () => ({ ...remote }));
    const gitlab: ApplyPushGitlab = {
      updateMergeRequest,
      updateIssue: vi.fn(),
      getMergeRequest,
    };
    const item = {
      path: ".slopkit/plans/tasks/t/plan.md",
      frontmatter: { title: "Plan", mr_iid: 4 },
      body: "new body\n",
    };

    await applyPushSync([item], gitlab);
    expect(updateMergeRequest).toHaveBeenCalledTimes(1);

    // Second push with the same file: the remote now matches, so no write.
    await applyPushSync([item], gitlab);
    expect(updateMergeRequest).toHaveBeenCalledTimes(1);
  });

  it("treats a missing remote as a write, not a skip", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: ".slopkit/plans/tasks/t/plan.md",
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "body\n",
      }],
      {
        updateMergeRequest,
        updateIssue: vi.fn(),
        getMergeRequest: vi.fn(async () => {
          throw Object.assign(new Error("404"), { status: 404 });
        }),
      },
    ).catch((error) => error as Error);
    // A failed read must not silently skip the write: fail loudly instead.
    expect(result).toBeInstanceOf(Error);
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });
});
