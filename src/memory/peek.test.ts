import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { peekMemoryDigest } from "./peek.ts";

describe("peekMemoryDigest", () => {
  it("formats digest from checkout files", async () => {
    const root = await mkdtemp(join(tmpdir(), "kit-peek-"));
    const mem = join(root, ".kit-memory");
    await mkdir(join(mem, "shared"), { recursive: true });
    await mkdir(join(mem, "roles/developer"), { recursive: true });
    await writeFile(join(mem, "shared/index.md"), "shared facts\n");
    await writeFile(join(mem, "roles/developer/index.md"), "role facts\n");
    await writeFile(
      join(mem, "roles/developer/timeline.md"),
      "- old\n- new\n",
    );
    const digest = peekMemoryDigest("developer", root);
    expect(digest).toContain("## Memory digest");
    expect(digest).toContain("shared facts");
    expect(digest).toContain("role facts");
    expect(digest).toContain("- new");
  });

  it("returns empty when checkout missing", () => {
    expect(peekMemoryDigest("developer", "/tmp/no-such-kit-memory-root-xyz"))
      .toBe("");
  });
});
