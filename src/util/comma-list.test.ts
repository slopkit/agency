import { describe, expect, it } from "vitest";
import { commaListIncludes, projectListIncludes } from "./comma-list.ts";

describe("commaListIncludes", () => {
  it("matches a trimmed entry and ignores empty entries", () => {
    expect(commaListIncludes(" a , b ,", "b")).toBe(true);
    expect(commaListIncludes("a,b", "c")).toBe(false);
    expect(commaListIncludes(undefined, "a")).toBe(false);
  });

  it("treats * as every value only when wildcard is enabled", () => {
    expect(commaListIncludes("*", "anything", { wildcard: true })).toBe(true);
    expect(commaListIncludes("*,a", "b", { wildcard: true })).toBe(true);
    expect(commaListIncludes("*", "anything")).toBe(false);
  });
});

describe("projectListIncludes", () => {
  it("trims the project path and refuses an empty one", () => {
    expect(projectListIncludes("group/project", " group/project ")).toBe(true);
    expect(projectListIncludes("*,group/project", "group/other", { wildcard: true }))
      .toBe(true);
    expect(projectListIncludes("group/project", "  ")).toBe(false);
    expect(projectListIncludes("group/project", undefined)).toBe(false);
  });
});
