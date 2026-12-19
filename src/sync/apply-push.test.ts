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
      {
        updateMergeRequest,
        updateIssue,
        getMergeRequest: vi.fn(async () => ({
          title: "Old",
          description: "old\n",
          state: "opened",
        })),
      },
    );
    expect(updateMergeRequest).toHaveBeenCalledWith(1, {
      title: "Demo Spec",
      description: "Spec body",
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
      duplicates: [],
      closed: [],
      failed: [],
    });
  });

  it("skips a file whose remote description already matches", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const getMergeRequest = vi.fn(async () => ({
      title: "Plan",
      description: "Plan body\n",
      state: "opened",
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
    const remote = { title: "Plan", description: "old body\n", state: "opened" };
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

  it("does not write blind when one file's MR cannot be read", async () => {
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
          return { title: "Fine", description: "old\n", state: "opened" };
        }),
      },
    );
    // The unreadable target is reported instead of written blind; the other
    // still updates and neither aborts the batch.
    expect(updateMergeRequest).not.toHaveBeenCalledWith(1, expect.anything());
    expect(updateMergeRequest).toHaveBeenCalledWith(2, expect.anything());
    expect(result.updated.map((u) => u.iid)).toEqual([2]);
    expect(result.failed).toEqual([
      {
        path: ".slopkit/plans/tasks/broken/plan.md",
        message: "401 Unauthorized",
      },
    ]);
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
        getMergeRequest: vi.fn(async () => ({
          title: "Old",
          description: "old\n",
          state: "opened",
        })),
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

  it("reports an unreadable remote instead of writing it blind", async () => {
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
    // With the state unknown a write could touch a merged merge request; the
    // target is failed so the next push retries it.
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result.failed).toEqual([
      { path: ".slopkit/plans/tasks/t/plan.md", message: "404" },
    ]);
  });
});

describe("applyPushSync and a merge request's draft state", () => {
  const item = (title: string, body = "body\n") => ({
    path: ".slopkit/plans/tasks/t/plan.md",
    frontmatter: { title, mr_iid: 4 },
    body,
  });

  function gitlabWith(remote: {
    title: string;
    description?: string | null;
    draft?: boolean;
  }) {
    const updateMergeRequest = vi.fn(
      async (_iid: number, _body: Record<string, unknown>) => ({}),
    );
    const gitlab: ApplyPushGitlab = {
      updateMergeRequest,
      updateIssue: vi.fn(),
      getMergeRequest: vi.fn(async () => ({ state: "opened", ...remote })),
    };
    return { gitlab, updateMergeRequest };
  }

  it("keeps a draft merge request draft when the authored title changes", async () => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: "Draft: Old title",
      description: "body\n",
      draft: true,
    });
    const result = await applyPushSync([item("New title")], gitlab);
    expect(updateMergeRequest).toHaveBeenCalledWith(4, {
      title: "Draft: New title",
      description: "body",
    });
    expect(result.updated).toEqual([
      { path: ".slopkit/plans/tasks/t/plan.md", kind: "mr", iid: 4 },
    ]);
  });

  it("does not double a draft prefix the authored title already carries", async () => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: "Draft: Old title",
      description: "body\n",
      draft: true,
    });
    await applyPushSync([item("Draft: New title")], gitlab);
    expect(updateMergeRequest).toHaveBeenCalledWith(4, {
      title: "Draft: New title",
      description: "body",
    });
  });

  it("sends the plain title to a ready merge request when the authored title changes", async () => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: "Old title",
      description: "body\n",
      draft: false,
    });
    await applyPushSync([item("New title")], gitlab);
    expect(updateMergeRequest).toHaveBeenCalledWith(4, {
      title: "New title",
      description: "body",
    });
  });

  it("strips a draft prefix from the authored title of a ready merge request", async () => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: "Old title",
      description: "body\n",
      draft: false,
    });
    await applyPushSync([item("Draft: New title")], gitlab);
    expect(updateMergeRequest).toHaveBeenCalledWith(4, {
      title: "New title",
      description: "body",
    });
  });

  it.each([
    ["Draft: ", "Draft: Plan"],
    ["[Draft] ", "[Draft] Plan"],
    ["(Draft) ", "(Draft) Plan"],
    ["WIP: ", "WIP: Plan"],
    ["draft:", "draft:Plan"],
    ["[DRAFT]", "[DRAFT]Plan"],
    ["(draft)  ", "(draft)  Plan"],
    ["wip: ", "wip: Plan"],
  ])("treats remote prefix %j as the authored title", async (_label, remote) => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: remote,
      description: "body\n",
      draft: true,
    });
    const result = await applyPushSync([item("Plan")], gitlab);
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result.unchanged).toEqual([".slopkit/plans/tasks/t/plan.md"]);
  });

  it("treats an absent draft value as not draft", async () => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: "Old title",
      description: "body\n",
    });
    await applyPushSync([item("New title")], gitlab);
    expect(updateMergeRequest).toHaveBeenCalledWith(4, {
      title: "New title",
      description: "body",
    });
  });

  it("omits the title on a description-only change to a draft merge request", async () => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: "Draft: Plan",
      description: "old body\n",
      draft: true,
    });
    await applyPushSync([item("Plan", "new body\n")], gitlab);
    const body = updateMergeRequest.mock.calls[0]?.[1] ?? {};
    expect(body.description).toBe("new body");
    expect(body).not.toHaveProperty("title");
  });

  it("omits the title on a description-only change to a ready merge request", async () => {
    const { gitlab, updateMergeRequest } = gitlabWith({
      title: "Plan",
      description: "old body\n",
      draft: false,
    });
    await applyPushSync([item("Plan", "new body\n")], gitlab);
    const body = updateMergeRequest.mock.calls[0]?.[1] ?? {};
    expect(body.description).toBe("new body");
    expect(body).not.toHaveProperty("title");
  });

  it("compares and writes issue titles exactly, even with a draft prefix", async () => {
    const updateIssue = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: ".slopkit/plans/epics/E-001/EPIC.md",
        frontmatter: { title: "Draft: notes", gitlab_iid: 9 },
        body: "Epic body\n",
      }],
      {
        updateMergeRequest: vi.fn(),
        updateIssue,
        getIssue: vi.fn(async () => ({
          title: "notes",
          description: "Epic body\n",
        })),
      },
    );
    expect(updateIssue).toHaveBeenCalledWith(9, {
      title: "Draft: notes",
      description: "Epic body\n",
    });
    expect(result.updated).toEqual([
      { path: ".slopkit/plans/epics/E-001/EPIC.md", kind: "issue", iid: 9 },
    ]);
  });

  it("leaves an issue unchanged when its exact title matches", async () => {
    const updateIssue = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: ".slopkit/plans/epics/E-001/EPIC.md",
        frontmatter: { title: "Draft: notes", gitlab_iid: 9 },
        body: "Epic body\n",
      }],
      {
        updateMergeRequest: vi.fn(),
        updateIssue,
        getIssue: vi.fn(async () => ({
          title: "Draft: notes",
          description: "Epic body\n",
        })),
      },
    );
    expect(updateIssue).not.toHaveBeenCalled();
    expect(result.unchanged).toEqual([
      ".slopkit/plans/epics/E-001/EPIC.md",
    ]);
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
        state: "opened",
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
        state: "opened",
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
        state: "opened",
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

describe("applyPushSync ownership, state and changed paths", () => {
  const SPEC = ".slopkit/specs/demo/SPEC.md";
  const PLAN = ".slopkit/plans/tasks/demo/plan.md";

  it("skips a target claimed by two files and names every claiming path", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const getMergeRequest = vi.fn(async () => ({
      title: "Old",
      description: "old",
      state: "opened",
    }));
    const result = await applyPushSync(
      [
        {
          path: SPEC,
          frontmatter: { title: "Spec", mr_iid: 4 },
          body: "spec body\n",
          changed: true,
        },
        {
          path: PLAN,
          frontmatter: { title: "Plan", mr_iid: 4 },
          body: "plan body\n",
          changed: false,
        },
      ],
      { updateMergeRequest, updateIssue: vi.fn(), getMergeRequest },
    );
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(getMergeRequest).not.toHaveBeenCalled();
    expect(result.duplicates).toEqual([
      { kind: "mr", iid: 4, paths: [PLAN, SPEC] },
    ]);
    expect(result.updated).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it("still updates an open merge request with one owning changed file", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: true,
      }],
      {
        updateMergeRequest,
        updateIssue: vi.fn(),
        getMergeRequest: vi.fn(async () => ({
          title: "Plan",
          description: "old body\n",
          state: "opened",
        })),
      },
    );
    expect(updateMergeRequest).toHaveBeenCalledOnce();
    expect(result.updated).toEqual([{ path: PLAN, kind: "mr", iid: 4 }]);
  });

  it.each(["merged", "closed"])(
    "never updates a %s merge request and counts it closed",
    async (state) => {
      const updateMergeRequest = vi.fn(async () => ({}));
      const result = await applyPushSync(
        [{
          path: PLAN,
          frontmatter: { title: "Plan", mr_iid: 4 },
          body: "new body\n",
          changed: true,
        }],
        {
          updateMergeRequest,
          updateIssue: vi.fn(),
          getMergeRequest: vi.fn(async () => ({
            title: "Plan",
            description: "old body\n",
            state,
          })),
        },
      );
      expect(updateMergeRequest).not.toHaveBeenCalled();
      expect(result.closed).toEqual([{ path: PLAN, kind: "mr", iid: 4 }]);
      expect(result.updated).toEqual([]);
      expect(result.failed).toEqual([]);
    },
  );

  it("does not write when the state read returns no state", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: true,
      }],
      {
        updateMergeRequest,
        updateIssue: vi.fn(),
        getMergeRequest: vi.fn(async () => ({
          title: "Plan",
          description: "old body\n",
        })),
      },
    );
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result.failed).toEqual([{
      path: PLAN,
      message: "merge request state could not be read",
    }]);
  });

  it("reports a merge request whose state reader is absent as failed", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: true,
      }],
      { updateMergeRequest, updateIssue: vi.fn() },
    );
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result.failed).toEqual([{
      path: PLAN,
      message: "merge request state could not be read (no reader)",
    }]);
  });

  it("does not write or report a file the push did not change", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: false,
      }],
      {
        updateMergeRequest,
        updateIssue: vi.fn(),
        getMergeRequest: vi.fn(async () => ({
          title: "Plan",
          description: "old body\n",
          state: "opened",
        })),
      },
    );
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result).toEqual({
      updated: [],
      skipped: [],
      unchanged: [],
      duplicates: [],
      closed: [],
      failed: [],
    });
  });

  it("applies the duplicate rule to issue targets too", async () => {
    const updateIssue = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [
        {
          path: ".slopkit/plans/epics/E-001/EPIC.md",
          frontmatter: { title: "Epic", gitlab_iid: 9 },
          body: "one\n",
          changed: true,
        },
        {
          path: ".slopkit/plans/epics/E-001/PLAN.md",
          frontmatter: { title: "Epic", gitlab_iid: 9 },
          body: "two\n",
          changed: false,
        },
      ],
      { updateMergeRequest: vi.fn(), updateIssue },
    );
    expect(updateIssue).not.toHaveBeenCalled();
    expect(result.duplicates).toEqual([{
      kind: "issue",
      iid: 9,
      paths: [
        ".slopkit/plans/epics/E-001/EPIC.md",
        ".slopkit/plans/epics/E-001/PLAN.md",
      ],
    }]);
  });
});
