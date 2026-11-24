import { describe, expect, it } from "vitest";
import {
  metaCommit,
  publishTargets,
  renderPublishMeta,
  shouldRebuild,
} from "./publish.ts";

describe("metaCommit", () => {
  it("reads the commit a meta page records", () => {
    expect(metaCommit("-# x\n\n- commit: `abc1234`\n")).toBe("abc1234");
    expect(metaCommit("- commit: abc1234\n")).toBe("abc1234");
  });

  it("reports no commit when there is no meta", () => {
    expect(metaCommit("")).toBeNull();
    expect(metaCommit(null)).toBeNull();
    expect(metaCommit("# no fields here")).toBeNull();
  });
});

describe("shouldRebuild", () => {
  it("builds on the first run and after a moved branch", () => {
    expect(shouldRebuild({ previousCommit: null, currentCommit: "a" })).toMatchObject({
      rebuild: true,
    });
    expect(shouldRebuild({ previousCommit: "a", currentCommit: "b" })).toMatchObject({
      rebuild: true,
    });
  });

  it("does nothing when the tree has not moved", () => {
    expect(shouldRebuild({ previousCommit: "a", currentCommit: "a" })).toMatchObject({
      rebuild: false,
    });
  });

  it("builds when a manual run forces it", () => {
    expect(
      shouldRebuild({ previousCommit: "a", currentCommit: "a", force: true }),
    ).toMatchObject({ rebuild: true, reason: "forced" });
  });
});

describe("publishTargets", () => {
  it("puts every page under the project's directory", () => {
    const targets = publishTargets(
      "slopkit/agency",
      [{ path: "code-map/index.md", content: "map" }],
      "meta",
    );
    expect(targets.map((target) => target.path)).toEqual([
      "projects/slopkit--agency/code-map/index.md",
      "projects/slopkit--agency/meta.md",
    ]);
  });
});

describe("renderPublishMeta", () => {
  it("records the commit the gate reads and the fallback that was used", () => {
    const meta = renderPublishMeta({
      commit: "abc1234",
      generated: "2026-11-20",
      extractor: "lsp",
      server: "typescript-language-server 4.3.3",
      files: 12,
      symbols: 90,
      modules: 3,
      fallbackFiles: 2,
    });
    expect(metaCommit(meta)).toBe("abc1234");
    expect(meta).toContain("- server: typescript-language-server 4.3.3");
    expect(meta).toContain("- fallback-files: 2");
  });
});
