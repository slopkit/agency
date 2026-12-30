import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isMissingFile, pathExists } from "./fs.ts";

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

describe("pathExists", () => {
  it("answers true for a file and false for one that is not there", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kit-fs-"));
    try {
      const file = join(dir, "there.txt");
      await writeFile(file, "x");
      expect(await pathExists(file)).toBe(true);
      expect(await pathExists(join(dir, "missing.txt"))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
