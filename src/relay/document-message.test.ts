import { describe, expect, it } from "vitest";
import { buildDocumentModeMessage } from "./document-message.ts";

describe("buildDocumentModeMessage", () => {
  it("asks for an inventory, a write-or-skip, and one source-MR note", () => {
    const msg = buildDocumentModeMessage({
      mrIid: 44,
      title: "Lower default timeout",
      defaultBranch: "master",
    });
    expect(msg).toContain('Merge request !44 ("Lower default timeout")');
    expect(msg).toContain("merged into master");
    expect(msg).toContain("check out master");
    expect(msg).toContain("persona-documenter");
    expect(msg).toContain("one note on this source MR");
    expect(msg).toContain("Do not merge this feature MR");
  });

  it("falls back when title is missing", () => {
    const msg = buildDocumentModeMessage({ mrIid: 1 });
    expect(msg).toContain('!1 ("untitled")');
    expect(msg).toContain("merged into main");
  });

  it("describes a direct default-branch push when there is no source MR", () => {
    const msg = buildDocumentModeMessage({
      commitSha: "deadbeef0123456789abcd",
      defaultBranch: "master",
    });
    expect(msg).toContain("deadbeef0123");
    expect(msg).toContain("pushed directly to master");
    expect(msg).toContain("one note on this commit");
    expect(msg).not.toContain("Merge request");
  });
});
