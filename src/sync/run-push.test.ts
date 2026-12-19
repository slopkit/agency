import { describe, expect, it, vi } from "vitest";
import { runPushSync, type PushComparison } from "./run-push.ts";

class FakeGitlab {
  async compareChanges(from: string, to: string) {
    expect(from).toBe("cafe0000");
    expect(to).toBe("deadbeef");
    return { paths: [".slopkit/specs/demo/SPEC.md"], truncated: false };
  }

  async listTree(path: string, ref: string) {
    expect(ref).toBe("deadbeef");
    if (path === ".slopkit/specs") {
      return [{ path: ".slopkit/specs/demo/SPEC.md", type: "blob" }];
    }
    return [];
  }

  async getFile(filePath: string) {
    expect(filePath).toBe(".slopkit/specs/demo/SPEC.md");
    return "---\ntitle: Demo\nmr_iid: 3\n---\n\nHello\n";
  }

  async getMergeRequest() {
    return { title: "Old", description: "old\n", state: "opened" };
  }

  updateMergeRequest = vi.fn(async () => ({}));
  updateIssue = vi.fn(async () => ({}));
}

describe("runPushSync", () => {
  it("uses GitLabClient methods on the prototype (not a spread object)", async () => {
    const gitlab = new FakeGitlab();
    const result = await runPushSync("deadbeef", gitlab, {
      previousSha: "cafe0000",
    });
    expect(gitlab.updateMergeRequest).toHaveBeenCalledWith(3, {
      title: "Demo",
      description: "\nHello",
    });
    expect(result.updated).toEqual([
      { path: ".slopkit/specs/demo/SPEC.md", kind: "mr", iid: 3 },
    ]);
  });

  it("writes only the changed mirror file from the push range", async () => {
    const updateMergeRequest = vi.fn(async () => ({}));
    const getMergeRequest = vi.fn(async (iid: number) => ({
      title: `MR ${iid}`,
      description: "old\n",
      state: "opened",
    }));
    const gitlab = {
      async compareChanges() {
        return { paths: [".slopkit/plans/tasks/demo/plan.md"], truncated: false };
      },
      async listTree(path: string) {
        if (path === ".slopkit/specs") {
          return [{ path: ".slopkit/specs/demo/SPEC.md", type: "blob" }];
        }
        return [{ path: ".slopkit/plans/tasks/demo/plan.md", type: "blob" }];
      },
      async getFile(filePath: string) {
        return filePath.includes("SPEC")
          ? "---\ntitle: Spec\nmr_iid: 2\n---\n\nspec\n"
          : "---\ntitle: Plan\nmr_iid: 3\n---\n\nplan\n";
      },
      getMergeRequest,
      updateMergeRequest,
      updateIssue: vi.fn(async () => ({})),
    };
    const result = await runPushSync("deadbeef", gitlab, {
      previousSha: "cafe0000",
    });
    expect(getMergeRequest).toHaveBeenCalledTimes(1);
    expect(getMergeRequest).toHaveBeenCalledWith(3);
    expect(updateMergeRequest).toHaveBeenCalledTimes(1);
    expect(updateMergeRequest).toHaveBeenCalledWith(3, expect.anything());
    expect(result.updated).toEqual([
      { path: ".slopkit/plans/tasks/demo/plan.md", kind: "mr", iid: 3 },
    ]);
  });

  it("makes no tree walk and no write when the range changes no mirror file", async () => {
    const listTree = vi.fn(async () => []);
    const getFile = vi.fn(async () => null);
    const updateMergeRequest = vi.fn(async () => ({}));
    const result = await runPushSync("deadbeef", {
      compareChanges: async () => ({ paths: ["README.md"], truncated: false }),
      listTree,
      getFile,
      getMergeRequest: vi.fn(),
      updateMergeRequest,
      updateIssue: vi.fn(),
    }, { previousSha: "cafe0000" });
    expect(listTree).not.toHaveBeenCalled();
    expect(getFile).not.toHaveBeenCalled();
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

  it.each<[string, PushComparison | undefined, RegExp]>([
    ["no previous SHA", undefined, /no previous SHA/],
    ["an empty comparison", { paths: [], truncated: false }, /empty comparison/],
    [
      "a truncated comparison",
      {
        paths: [".slopkit/specs/demo/SPEC.md"],
        truncated: true,
        truncationReason: "compare_timeout",
      },
      /comparison truncated: compare_timeout/,
    ],
  ])("writes nothing on %s", async (_label, comparison, reason) => {
    const listTree = vi.fn(async () => []);
    const updateMergeRequest = vi.fn(async () => ({}));
    const compareChanges = vi.fn(async () =>
      comparison ?? { paths: [], truncated: false }
    );
    const result = await runPushSync("deadbeef", {
      compareChanges,
      listTree,
      getFile: vi.fn(async () => null),
      getMergeRequest: vi.fn(),
      updateMergeRequest,
      updateIssue: vi.fn(),
    }, comparison === undefined ? {} : { previousSha: "cafe0000" });
    if (comparison === undefined) {
      expect(compareChanges).not.toHaveBeenCalled();
    }
    expect(listTree).not.toHaveBeenCalled();
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(result.unresolvedRange).toMatch(reason);
    expect(result.updated).toEqual([]);
  });

  it("records a branch deletion as an unresolved range", async () => {
    const compareChanges = vi.fn(async () => ({ paths: [], truncated: false }));
    const result = await runPushSync(null, {
      compareChanges,
      listTree: vi.fn(async () => []),
      getFile: vi.fn(async () => null),
      getMergeRequest: vi.fn(),
      updateMergeRequest: vi.fn(),
      updateIssue: vi.fn(),
    }, { previousSha: "cafe0000" });
    expect(compareChanges).not.toHaveBeenCalled();
    expect(result.unresolvedRange).toMatch(/deleted ref/);
  });

  it("writes nothing and records why a comparison failed", async () => {
    const listTree = vi.fn(async () => []);
    const result = await runPushSync("deadbeef", {
      compareChanges: async () => {
        throw new Error("compare 401 Unauthorized");
      },
      listTree,
      getFile: vi.fn(async () => null),
      getMergeRequest: vi.fn(),
      updateMergeRequest: vi.fn(),
      updateIssue: vi.fn(),
    }, { previousSha: "cafe0000" });
    expect(listTree).not.toHaveBeenCalled();
    expect(result.unresolvedRange).toMatch(/comparison failed: compare 401/);
  });
});

describe("runPushSync retry", () => {
  it("retries a flaky read instead of failing the push", async () => {
    let specCalls = 0;
    const gitlab = {
      async compareChanges() {
        return { paths: [".slopkit/specs/demo/SPEC.md"], truncated: false };
      },
      async listTree(path: string) {
        if (path === ".slopkit/specs") specCalls += 1;
        // One push landing while another is in flight gets a 401 from GitLab;
        // the collection is idempotent, so a second attempt settles it.
        if (specCalls === 1) {
          throw new Error("list tree .slopkit/specs: 401 Unauthorized");
        }
        if (path === ".slopkit/specs") {
          return [{ path: ".slopkit/specs/demo/SPEC.md", type: "blob" }];
        }
        return [];
      },
      async getFile() {
        return "---\ntitle: Demo\nmr_iid: 3\n---\n\nHello\n";
      },
      async getMergeRequest() {
        return { title: "Old", description: "old\n", state: "opened" };
      },
      async updateMergeRequest() {
        return {};
      },
      async updateIssue() {
        return {};
      },
    };
    const result = await runPushSync("deadbeef", gitlab, {
      previousSha: "cafe0000",
    });
    expect(specCalls).toBe(2);
    expect(result.updated).toHaveLength(1);
  });

  it("gives up after three attempts and surfaces the GitLab error", async () => {
    const gitlab = {
      async compareChanges() {
        return { paths: [".slopkit/specs/demo/SPEC.md"], truncated: false };
      },
      async listTree() {
        throw new Error("list tree .slopkit/specs: 401 Unauthorized");
      },
      async getFile() {
        return null;
      },
      async getMergeRequest() {
        return { title: "Old", description: "old\n", state: "opened" };
      },
      async updateMergeRequest() {
        return {};
      },
      async updateIssue() {
        return {};
      },
    };
    await expect(
      runPushSync("deadbeef", gitlab, { previousSha: "cafe0000" }),
    ).rejects.toThrow(/401 Unauthorized/);
  });
});
