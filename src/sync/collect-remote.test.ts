import { describe, expect, it } from "vitest";
import { collectPushItemsFromRepo } from "./collect-remote.ts";

describe("collectPushItemsFromRepo", () => {
  it("reads spec and plan markdown at a git ref", async () => {
    const result = await collectPushItemsFromRepo({
      ref: "abc123",
      async listTree(path, ref) {
        expect(ref).toBe("abc123");
        if (path === ".slopkit/specs") {
          return [
            { path: ".slopkit/specs/demo/SPEC.md", type: "blob" },
            { path: ".slopkit/specs/demo", type: "tree" },
          ];
        }
        if (path === ".slopkit/plans") {
          return [{ path: ".slopkit/plans/tasks/T.md", type: "blob" }];
        }
        return [];
      },
      async getFile(filePath) {
        if (filePath.endsWith("SPEC.md")) {
          return "---\ntitle: Demo\nmr_iid: 4\n---\n\nHello spec\n";
        }
        return "---\ntitle: Task\nmr_iid: 5\n---\n\nHello plan\n";
      },
    });
    expect(result.items.map((item) => ({
      path: item.path,
      mr: item.frontmatter.mr_iid,
      body: item.body.trim(),
    }))).toEqual([
      { path: ".slopkit/specs/demo/SPEC.md", mr: 4, body: "Hello spec" },
      { path: ".slopkit/plans/tasks/T.md", mr: 5, body: "Hello plan" },
    ]);
  });
});

describe("collectPushItemsFromRepo with a changed-path filter", () => {
  function repo(onTree: (path: string) => void) {
    return {
      async listTree(path: string) {
        onTree(path);
        if (path === ".slopkit/specs") {
          return [{ path: ".slopkit/specs/demo/SPEC.md", type: "blob" }];
        }
        if (path === ".slopkit/plans") {
          return [{ path: ".slopkit/plans/tasks/demo/plan.md", type: "blob" }];
        }
        return [];
      },
      async getFile(filePath: string) {
        return filePath.includes("SPEC")
          ? "---\ntitle: Demo\nmr_iid: 4\n---\n\nHello spec\n"
          : "---\ntitle: Task\nmr_iid: 4\n---\n\nHello plan\n";
      },
    };
  }

  it("marks only paths in the changed list while still reading ownership", async () => {
    const trees: string[] = [];
    const result = await collectPushItemsFromRepo({
      ref: "abc123",
      changedPaths: [".slopkit/specs/demo/SPEC.md", "README.md"],
      ...repo((path) => trees.push(path)),
    });
    expect(trees).toEqual([".slopkit/specs", ".slopkit/plans"]);
    expect(result.items.map((item) => ({
      path: item.path,
      changed: item.changed,
    }))).toEqual([
      { path: ".slopkit/specs/demo/SPEC.md", changed: true },
      { path: ".slopkit/plans/tasks/demo/plan.md", changed: false },
    ]);
  });

  it("does not walk the mirror tree when no changed path is a mirror file", async () => {
    const trees: string[] = [];
    const result = await collectPushItemsFromRepo({
      ref: "abc123",
      changedPaths: ["README.md", "src/app.ts"],
      ...repo((path) => trees.push(path)),
    });
    expect(trees).toEqual([]);
    expect(result.items).toEqual([]);
  });
});
