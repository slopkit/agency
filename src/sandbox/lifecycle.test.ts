import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  consumeColdStartHint,
  markColdStartHint,
} from "./cold-start.ts";
import { ensureSandboxLayout, wipeMrSandboxes } from "./lifecycle.ts";
import { sandboxLayout, sandboxRoot } from "./paths.ts";

describe("lifecycle", () => {
  let root: string;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("ensureSandboxLayout creates repo, wiki, data", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-life-"));
    const dir = sandboxRoot("1", 2, "developer", root);
    await ensureSandboxLayout(dir);
    const layout = sandboxLayout(dir);
    expect(existsSync(layout.repo)).toBe(true);
    expect(existsSync(layout.wiki)).toBe(true);
    expect(existsSync(layout.data)).toBe(true);
  });

  it("wipeMrSandboxes removes all role sandboxes under the MR", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-life-"));
    const a = sandboxRoot("7", 3, "developer", root);
    const b = sandboxRoot("7", 3, "reviewer", root);
    await mkdir(join(a, "repo"), { recursive: true });
    await mkdir(join(b, "data"), { recursive: true });
    await writeFile(join(a, "repo", "x"), "keep");

    await wipeMrSandboxes("7", 3, root);

    expect(existsSync(a)).toBe(false);
    expect(existsSync(b)).toBe(false);
    expect(existsSync(join(root, "7", "3"))).toBe(false);
  });

  it("cold-start hint uses paths root and consumes once", () => {
    root = mkdtempSync(join(tmpdir(), "kit-life-"));
    markColdStartHint("7", 3, root);
    expect(existsSync(join(root, "7", "3", ".cold-start"))).toBe(true);
    expect(consumeColdStartHint("7", 3, root)).toBe(true);
    expect(consumeColdStartHint("7", 3, root)).toBe(false);
  });
});
