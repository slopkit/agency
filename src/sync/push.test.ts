import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncPush } from "./push.ts";
import { syncPull } from "./pull.ts";
import { serializeFrontmatter } from "./frontmatter.ts";

describe("syncPush", () => {
  it("collects markdown under .slopkit/specs and plans", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-sync-"));
    const specDir = join(root, ".slopkit", "specs", "demo");
    await mkdir(specDir, { recursive: true });
    await writeFile(
      join(specDir, "SPEC.md"),
      serializeFrontmatter({ title: "Demo", mr_iid: 7 }, "Spec body\n"),
      "utf8",
    );
    const result = await syncPush(root);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].frontmatter.mr_iid).toBe(7);
    expect(result.items[0].body).toContain("Spec body");
  });
});

describe("syncPull", () => {
  it("writes mirrored files with synced_at", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-pull-"));
    const result = await syncPull(root, [
      {
        relativePath: ".slopkit/plans/epics/E-001/EPIC.md",
        frontmatter: { title: "Epic", gitlab_iid: 3 },
        body: "Epic body\n",
        notes: "note one\n",
      },
    ]);
    expect(result.written).toHaveLength(2);
    const md = await readFile(
      join(root, ".slopkit/plans/epics/E-001/EPIC.md"),
      "utf8",
    );
    expect(md).toContain("gitlab_iid: 3");
    expect(md).toContain("synced_at:");
    expect(md).toContain("Epic body");
  });
});
