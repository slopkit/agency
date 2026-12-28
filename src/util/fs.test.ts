import { describe, expect, it } from "vitest";
import { isMissingFile } from "./fs.ts";

describe("isMissingFile", () => {
  it("is true only for an ENOENT error", () => {
    expect(isMissingFile(Object.assign(new Error("missing"), { code: "ENOENT" })))
      .toBe(true);
    expect(isMissingFile(Object.assign(new Error("exists"), { code: "EEXIST" })))
      .toBe(false);
    expect(isMissingFile(new Error("missing"))).toBe(false);
  });

  it("answers false for values that are not errors", () => {
    expect(isMissingFile(null)).toBe(false);
    expect(isMissingFile(undefined)).toBe(false);
    expect(isMissingFile("ENOENT")).toBe(false);
  });
});
