import { describe, expect, it } from "vitest";
import { commaListIncludes } from "./comma-list.ts";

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
