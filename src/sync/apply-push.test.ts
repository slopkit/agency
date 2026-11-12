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
      failed: [],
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

  it("keeps going when one file's MR cannot be read", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [
        {
          path: ".slopkit/plans/tasks/broken/plan.md",
          frontmatter: { title: "Broken", mr_iid: 1 },
          body: "one\n",
        },
        {
          path: ".slopkit/plans/tasks/fine/plan.md",
          frontmatter: { title: "Fine", mr_iid: 2 },
          body: "two\n",
        },
      ],
      {
        updateMergeRequest,
        updateIssue: vi.fn(),
        getMergeRequest: vi.fn(async (iid: number) => {
          if (iid === 1) throw new Error("401 Unauthorized");
          return { title: "Fine", description: "old\n" };
        }),
      },
    );
    expect(result.failed).toEqual([]);
    // The unreadable one is written anyway; the other is updated because the
    // text differs. Neither aborts the batch.
    expect(updateMergeRequest).toHaveBeenCalledWith(1, expect.anything());
    expect(updateMergeRequest).toHaveBeenCalledWith(2, expect.anything());
    expect(result.updated.map((u) => u.iid)).toEqual([1, 2]);
  });

  it("records a write GitLab refused instead of throwing", async () => {
    const result = await applyPushSync(
      [{
        path: ".slopkit/plans/tasks/t/plan.md",
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "body\n",
      }],
      {
        updateMergeRequest: vi.fn(async () => {
          throw new Error("update MR: 403 Forbidden");
        }),
        updateIssue: vi.fn(),
      },
    );
    expect(result.updated).toEqual([]);
    expect(result.failed).toEqual([
      {
        path: ".slopkit/plans/tasks/t/plan.md",
        message: "update MR: 403 Forbidden",
      },
    ]);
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
    );
    // A failed read must not swallow the write: we cannot prove it is unchanged.
    expect(updateMergeRequest).toHaveBeenCalledTimes(1);
    expect(result.failed).toEqual([]);
  });
});

describe("applyPushSync and the blocks a file never wrote", () => {
  const SESSIONS = [
    "<!-- kit:sessions -->",
    "",
    "**Agent sessions**",
    "",
    "- developer · `agency-102-203-developer` · [open session](https://rig.example/sessions/agency-102-203-developer)",
    "",
    "<!-- /kit:sessions -->",
  ].join("\n");

  const PLAN_BLOCK = [
    "<!-- kit:plan -->",
    "",
    "## Problem",
    "",
    "x",
    "",
    "## What changes",
    "",
    "y",
    "",
    "## Acceptance criteria",
    "",
    "z",
    "",
    "<!-- /kit:plan -->",
  ].join("\n");

  const EXECUTION_BLOCK = [
    "<!-- kit:execution -->",
    "",
    "## What was built",
    "",
    "x",
    "",
    "## Proof",
    "",
    "y",
    "",
    "<!-- /kit:execution -->",
  ].join("\n");

  const item = {
    path: ".slopkit/plans/tasks/t/plan.md",
    frontmatter: { title: "Plan", mr_iid: 4 },
    body: "New body.\n",
  };

  it("reports a file unchanged when only the session block differs", async () => {
    const updateMergeRequest = vi.fn(async (
      _iid: number,
      body: Record<string, unknown>,
    ) => body);
    const result = await applyPushSync([item], {
      updateMergeRequest,
      updateIssue: vi.fn(),
      getMergeRequest: vi.fn(async () => ({
        title: "Plan",
        description: `New body.\n\n${SESSIONS}`,
      })),
    });
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result.unchanged).toEqual([item.path]);
  });

  it("carries the session block through a body rewrite", async () => {
    const updateMergeRequest = vi.fn(async (
      _iid: number,
      body: Record<string, unknown>,
    ) => body);
    await applyPushSync([item], {
      updateMergeRequest,
      updateIssue: vi.fn(),
      getMergeRequest: vi.fn(async () => ({
        title: "Plan",
        description: `Old body.\n\n${SESSIONS}`,
      })),
    });
    const written = String(
      updateMergeRequest.mock.calls[0]?.[1]?.description ?? "",
    );
    expect(written.startsWith("New body.")).toBe(true);
    expect(written).not.toContain("Old body.");
    expect(written).toContain(SESSIONS);
  });

  it("carries every owned block, not just the session index", async () => {
    const updateMergeRequest = vi.fn(async (
      _iid: number,
      body: Record<string, unknown>,
    ) => body);
    const remote = [
      "Old body.",
      "",
      PLAN_BLOCK,
      "",
      EXECUTION_BLOCK,
      "",
      SESSIONS,
    ].join("\n");
    const result = await applyPushSync([item], {
      updateMergeRequest,
      updateIssue: vi.fn(),
      getMergeRequest: vi.fn(async () => ({
        title: "Plan",
        description: remote,
      })),
    });
    expect(result.updated).toHaveLength(1);
    const written = String(
      updateMergeRequest.mock.calls[0]?.[1]?.description ?? "",
    );
    expect(written).toContain(PLAN_BLOCK);
    expect(written).toContain(EXECUTION_BLOCK);
    expect(written).toContain(SESSIONS);
  });
});
