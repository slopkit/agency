import { describe, expect, it, vi } from "vitest";
import { runPushSync } from "./run-push.ts";

class FakeGitlab {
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

  updateMergeRequest = vi.fn(async () => ({}));
  updateIssue = vi.fn(async () => ({}));
}

describe("runPushSync", () => {
  it("uses GitLabClient methods on the prototype (not a spread object)", async () => {
    const gitlab = new FakeGitlab();
    const result = await runPushSync("deadbeef", gitlab);
    expect(gitlab.updateMergeRequest).toHaveBeenCalledWith(3, {
      title: "Demo",
      description: "\nHello\n",
    });
    expect(result.updated).toEqual([
      { path: ".slopkit/specs/demo/SPEC.md", kind: "mr", iid: 3 },
    ]);
  });
});

describe("runPushSync retry", () => {
  it("retries a flaky read instead of failing the push", async () => {
    let specCalls = 0;
    const gitlab = {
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
      async updateMergeRequest() {
        return {};
      },
      async updateIssue() {
        return {};
      },
    };
    const result = await runPushSync("deadbeef", gitlab);
    expect(specCalls).toBe(2);
    expect(result.updated).toHaveLength(1);
  });

  it("gives up after three attempts and surfaces the GitLab error", async () => {
    const gitlab = {
      async listTree() {
        throw new Error("list tree .slopkit/specs: 401 Unauthorized");
      },
      async getFile() {
        return null;
      },
      async updateMergeRequest() {
        return {};
      },
      async updateIssue() {
        return {};
      },
    };
    await expect(runPushSync("deadbeef", gitlab)).rejects.toThrow(/401 Unauthorized/);
  });
});
