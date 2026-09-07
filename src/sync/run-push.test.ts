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
