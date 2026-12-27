import { describe, expect, it, vi } from "vitest";
import { applyPushSync, type ApplyPushForge } from "./apply-push.ts";

describe("applyPushSync", () => {
  it("updates MRs and issues that already have iids", async () => {
    const updateChange = vi.fn(async () => ({}));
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
        updateChange,
        updateIssue,
        getChange: vi.fn(async () => ({
          title: "Old",
          description: "old\n",
          state: "open",
        })),
      },
    );
    expect(updateChange).toHaveBeenCalledWith(1, {
      title: "Demo Spec",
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

  it("skips a file whose remote title already matches", async () => {
    const updateChange = vi.fn(async () => ({}));
    const getChange = vi.fn(async () => ({
      title: "Plan",
      description: "Written by a person.",
      state: "open",
    }));
    const result = await applyPushSync(
      [{
        path: ".slopkit/plans/tasks/t/plan.md",
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "Plan body\n",
      }],
      { updateChange, updateIssue: vi.fn(), getChange },
    );
    expect(updateChange).not.toHaveBeenCalled();
    expect(result.updated).toEqual([]);
    expect(result.unchanged).toEqual([".slopkit/plans/tasks/t/plan.md"]);
    expect(result.skipped).toEqual([]);
  });

  it("writes once when the remote title differs, then leaves it alone", async () => {
    const remote = { title: "Old plan", state: "open" };
    const updateChange = vi.fn(async (
      _iid: number,
      body: Record<string, unknown>,
    ) => {
      remote.title = String(body.title);
    });
    const getChange = vi.fn(async () => ({ ...remote }));
    const gitlab: ApplyPushForge = {
      updateChange,
      updateIssue: vi.fn(),
      getChange,
    };
    const item = {
      path: ".slopkit/plans/tasks/t/plan.md",
      frontmatter: { title: "Plan", mr_iid: 4 },
      body: "new body\n",
    };

    await applyPushSync([item], gitlab);
    expect(updateChange).toHaveBeenCalledTimes(1);

    // Second push with the same file: the remote now matches, so no write.
    await applyPushSync([item], gitlab);
    expect(updateChange).toHaveBeenCalledTimes(1);
  });

  it("does not write blind when one file's MR cannot be read", async () => {
    const updateChange = vi.fn(async () => ({}));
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
        updateChange,
        updateIssue: vi.fn(),
        getChange: vi.fn(async (iid: number) => {
          if (iid === 1) throw new Error("401 Unauthorized");
          return { title: "Old", description: "old\n", state: "open" };
        }),
      },
    );
    // The unreadable target is reported instead of written blind; the other
    // still updates and neither aborts the batch.
    expect(updateChange).not.toHaveBeenCalledWith(1, expect.anything());
    expect(updateChange).toHaveBeenCalledWith(2, expect.anything());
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
        updateChange: vi.fn(async () => {
          throw new Error("update MR: 403 Forbidden");
        }),
        updateIssue: vi.fn(),
        getChange: vi.fn(async () => ({
          title: "Old",
          description: "old\n",
          state: "open",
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
    const updateChange = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: ".slopkit/plans/tasks/t/plan.md",
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "body\n",
      }],
      {
        updateChange,
        updateIssue: vi.fn(),
        getChange: vi.fn(async () => {
          throw Object.assign(new Error("404"), { status: 404 });
        }),
      },
    );
    // With the state unknown a write could touch a merged merge request; the
    // target is failed so the next push retries it.
    expect(updateChange).not.toHaveBeenCalled();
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
    const updateChange = vi.fn(
      async (_iid: number, _body: Record<string, unknown>) => ({}),
    );
    const gitlab: ApplyPushForge = {
      updateChange,
      updateIssue: vi.fn(),
      getChange: vi.fn(async () => ({ state: "open", ...remote })),
    };
    return { gitlab, updateChange };
  }

  it("keeps a draft merge request draft when the authored title changes", async () => {
    const { gitlab, updateChange } = gitlabWith({
      title: "Draft: Old title",
      description: "body\n",
      draft: true,
    });
    const result = await applyPushSync([item("New title")], gitlab);
    expect(updateChange).toHaveBeenCalledWith(4, {
      title: "Draft: New title",
    });
    expect(result.updated).toEqual([
      { path: ".slopkit/plans/tasks/t/plan.md", kind: "mr", iid: 4 },
    ]);
  });

  it("does not double a draft prefix the authored title already carries", async () => {
    const { gitlab, updateChange } = gitlabWith({
      title: "Draft: Old title",
      description: "body\n",
      draft: true,
    });
    await applyPushSync([item("Draft: New title")], gitlab);
    expect(updateChange).toHaveBeenCalledWith(4, {
      title: "Draft: New title",
    });
  });

  it("sends the plain title to a ready merge request when the authored title changes", async () => {
    const { gitlab, updateChange } = gitlabWith({
      title: "Old title",
      description: "body\n",
      draft: false,
    });
    await applyPushSync([item("New title")], gitlab);
    expect(updateChange).toHaveBeenCalledWith(4, {
      title: "New title",
    });
  });

  it("strips a draft prefix from the authored title of a ready merge request", async () => {
    const { gitlab, updateChange } = gitlabWith({
      title: "Old title",
      description: "body\n",
      draft: false,
    });
    await applyPushSync([item("Draft: New title")], gitlab);
    expect(updateChange).toHaveBeenCalledWith(4, {
      title: "New title",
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
    const { gitlab, updateChange } = gitlabWith({
      title: remote,
      description: "body\n",
      draft: true,
    });
    const result = await applyPushSync([item("Plan")], gitlab);
    expect(updateChange).not.toHaveBeenCalled();
    expect(result.unchanged).toEqual([".slopkit/plans/tasks/t/plan.md"]);
  });

  it("treats an absent draft value as not draft", async () => {
    const { gitlab, updateChange } = gitlabWith({
      title: "Old title",
      description: "body\n",
    });
    await applyPushSync([item("New title")], gitlab);
    expect(updateChange).toHaveBeenCalledWith(4, {
      title: "New title",
    });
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
        updateChange: vi.fn(),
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
        updateChange: vi.fn(),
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

describe("applyPushSync and a merge request's description", () => {
  const item = {
    path: ".slopkit/plans/tasks/t/plan.md",
    frontmatter: { title: "Plan", mr_iid: 4 },
    body: "The whole plan.\n",
  };

  function forgeWith(title: string) {
    const updateChange = vi.fn(
      async (_iid: number, body: Record<string, unknown>) => body,
    );
    const forge: ApplyPushForge = {
      updateChange,
      updateIssue: vi.fn(),
      getChange: vi.fn(async () => ({
        title,
        description: "<!-- kit:plan -->\n\nx\n\n<!-- /kit:plan -->",
        state: "open",
      })),
    };
    return { forge, updateChange };
  }

  it("leaves the description alone when the plan text changes", async () => {
    const { forge, updateChange } = forgeWith("Plan");
    const result = await applyPushSync([item], forge);
    expect(updateChange).not.toHaveBeenCalled();
    expect(result.unchanged).toEqual([item.path]);
  });

  it("sends no description with a changed title", async () => {
    const { forge, updateChange } = forgeWith("Old plan");
    await applyPushSync([item], forge);
    expect(updateChange).toHaveBeenCalledExactlyOnceWith(4, { title: "Plan" });
  });

  it("writes nothing for a file with no title", async () => {
    const { forge, updateChange } = forgeWith("Old plan");
    const result = await applyPushSync(
      [{ ...item, frontmatter: { mr_iid: 4 } }],
      forge,
    );
    expect(updateChange).not.toHaveBeenCalled();
    expect(result.unchanged).toEqual([item.path]);
  });
});

describe("applyPushSync ownership, state and changed paths", () => {
  const SPEC = ".slopkit/specs/demo/SPEC.md";
  const PLAN = ".slopkit/plans/tasks/demo/plan.md";

  it("skips a target claimed by two files and names every claiming path", async () => {
    const updateChange = vi.fn(async () => ({}));
    const getChange = vi.fn(async () => ({
      title: "Old",
      description: "old",
      state: "open",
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
      { updateChange, updateIssue: vi.fn(), getChange },
    );
    expect(updateChange).not.toHaveBeenCalled();
    expect(getChange).not.toHaveBeenCalled();
    expect(result.duplicates).toEqual([
      { kind: "mr", iid: 4, paths: [PLAN, SPEC] },
    ]);
    expect(result.updated).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it("still updates an open merge request with one owning changed file", async () => {
    const updateChange = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: true,
      }],
      {
        updateChange,
        updateIssue: vi.fn(),
        getChange: vi.fn(async () => ({
          title: "Old plan",
          description: "old body\n",
          state: "open",
        })),
      },
    );
    expect(updateChange).toHaveBeenCalledOnce();
    expect(result.updated).toEqual([{ path: PLAN, kind: "mr", iid: 4 }]);
  });

  it.each(["merged", "closed"])(
    "never updates a %s merge request and counts it closed",
    async (state) => {
      const updateChange = vi.fn(async () => ({}));
      const result = await applyPushSync(
        [{
          path: PLAN,
          frontmatter: { title: "Plan", mr_iid: 4 },
          body: "new body\n",
          changed: true,
        }],
        {
          updateChange,
          updateIssue: vi.fn(),
          getChange: vi.fn(async () => ({
            title: "Plan",
            description: "old body\n",
            state,
          })),
        },
      );
      expect(updateChange).not.toHaveBeenCalled();
      expect(result.closed).toEqual([{ path: PLAN, kind: "mr", iid: 4 }]);
      expect(result.updated).toEqual([]);
      expect(result.failed).toEqual([]);
    },
  );

  it("does not write when the state read returns no state", async () => {
    const updateChange = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: true,
      }],
      {
        updateChange,
        updateIssue: vi.fn(),
        getChange: vi.fn(async () => ({
          title: "Plan",
          description: "old body\n",
        })),
      },
    );
    expect(updateChange).not.toHaveBeenCalled();
    expect(result.failed).toEqual([{
      path: PLAN,
      message: "merge request state could not be read",
    }]);
  });

  it("reports a merge request whose state reader is absent as failed", async () => {
    const updateChange = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: true,
      }],
      { updateChange, updateIssue: vi.fn() },
    );
    expect(updateChange).not.toHaveBeenCalled();
    expect(result.failed).toEqual([{
      path: PLAN,
      message: "merge request state could not be read (no reader)",
    }]);
  });

  it("does not write or report a file the push did not change", async () => {
    const updateChange = vi.fn(async () => ({}));
    const result = await applyPushSync(
      [{
        path: PLAN,
        frontmatter: { title: "Plan", mr_iid: 4 },
        body: "new body\n",
        changed: false,
      }],
      {
        updateChange,
        updateIssue: vi.fn(),
        getChange: vi.fn(async () => ({
          title: "Plan",
          description: "old body\n",
          state: "open",
        })),
      },
    );
    expect(updateChange).not.toHaveBeenCalled();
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
      { updateChange: vi.fn(), updateIssue },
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
