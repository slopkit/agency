import { describe, expect, it } from "vitest";
import { forgeLinks } from "./types.ts";

describe("forgeLinks", () => {
  it("builds GitLab merge request, note, commit and branch pages", () => {
    const links = forgeLinks("gitlab", "https://gitlab.example/g/p/");
    expect(links.repo).toBe("https://gitlab.example/g/p");
    expect(links.change(42)).toBe("https://gitlab.example/g/p/-/merge_requests/42");
    expect(links.changeNote(42, 7)).toBe(
      "https://gitlab.example/g/p/-/merge_requests/42#note_7",
    );
    expect(links.commit("abc")).toBe("https://gitlab.example/g/p/-/commit/abc");
    expect(links.branch("task/x")).toBe("https://gitlab.example/g/p/-/tree/task/x");
  });

  it("builds GitHub pull request, comment, commit and branch pages", () => {
    const links = forgeLinks("github", "https://github.com/o/r");
    expect(links.change(5)).toBe("https://github.com/o/r/pull/5");
    expect(links.changeNote(5, 9)).toBe("https://github.com/o/r/pull/5#issuecomment-9");
    expect(links.commit("abc")).toBe("https://github.com/o/r/commit/abc");
    expect(links.branch("main")).toBe("https://github.com/o/r/tree/main");
  });
});
