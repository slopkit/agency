import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  memoryList,
  memoryRead,
  memorySearch,
  memoryWrite,
} from "./store.ts";

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "kit-mem-"));
  await mkdir(join(dir, "shared"), { recursive: true });
  await mkdir(join(dir, "roles/developer"), { recursive: true });
  await writeFile(join(dir, "shared/index.md"), "# shared\n");
  await writeFile(join(dir, "roles/developer/index.md"), "# role\n");
  await writeFile(join(dir, "roles/developer/notes.md"), "alpha beta\n");
  return {
    dir,
    project: {
      id: 1,
      pathWithNamespace: "g/m",
      httpUrlToRepo: "https://example/g/m.git",
      defaultBranch: "main",
    },
    branch: "main",
  };
}

describe("memory store", () => {
  it("reads and lists under scope", async () => {
    const repo = await fixture();
    expect(
      await memoryRead(repo, { scope: "shared", role: "developer" }),
    ).toContain("shared");
    const listed = await memoryList(repo, {
      scope: "role",
      role: "developer",
    });
    expect(listed).toContain("roles/developer/notes.md");
  });

  it("reads back every path memoryList returns, in both scopes", async () => {
    const repo = await fixture();
    for (const scope of ["role", "shared"] as const) {
      const listed = await memoryList(repo, { scope, role: "developer" });
      expect(listed.length).toBeGreaterThan(0);
      for (const p of listed) {
        // Assert against the file on disk, not just "the resolver returned
        // something": a double-rooted path would still resolve and then ENOENT.
        const expected = await readFile(join(repo.dir, p), "utf8");
        await expect(
          memoryRead(repo, { scope, role: "developer", path: p }),
        ).resolves.toBe(expected);
      }
      await expect(
        memoryRead(repo, { scope, role: "developer", path: "index.md" }),
      ).resolves.toBe(await readFile(join(repo.dir, listed[0]), "utf8"));
    }
  });

  it("reads a scope-both search hit with either scope argument", async () => {
    const repo = await fixture();
    const hits = await memorySearch(repo, {
      scope: "both",
      role: "developer",
      query: "shared",
      runRg: async () =>
        "shared/index.md:1:# shared\nroles/developer/notes.md:1:alpha beta",
    });
    expect(hits.map((h) => h.path)).toEqual([
      "shared/index.md",
      "roles/developer/notes.md",
    ]);
    // memory_read takes a single scope, but the returned paths are already
    // repo-rooted, so both open the file each hit names.
    for (const scope of ["role", "shared"] as const) {
      for (const hit of hits) {
        await expect(
          memoryRead(repo, { scope, role: "developer", path: hit.path }),
        ).resolves.toBe(await readFile(join(repo.dir, hit.path), "utf8"));
      }
    }
  });

  it("resolves the repo-rooted and scope-relative forms to the same body", async () => {
    const repo = await fixture();
    const relative = await memoryRead(repo, {
      scope: "role",
      role: "developer",
      path: "notes.md",
    });
    const rooted = await memoryRead(repo, {
      scope: "role",
      role: "developer",
      path: "roles/developer/notes.md",
    });
    expect(relative).toBe("alpha beta\n");
    expect(rooted).toBe(relative);
  });

  it("writes then commits via injected push", async () => {
    const repo = await fixture();
    const commitAndPush = vi.fn(async () => {});
    const out = await memoryWrite(repo, {
      scope: "role",
      role: "developer",
      path: "new.md",
      content: "hi",
      token: "t",
      commitAndPush,
    });
    expect(out.path).toBe("roles/developer/new.md");
    expect(
      await memoryRead(repo, {
        scope: "role",
        role: "developer",
        path: "new.md",
      }),
    ).toBe("hi");
    expect(commitAndPush).toHaveBeenCalled();
  });

  it("searches via rg adapter", async () => {
    const repo = await fixture();
    const hits = await memorySearch(repo, {
      scope: "both",
      role: "developer",
      query: "alpha",
      runRg: async () => "roles/developer/notes.md:1:alpha beta",
    });
    expect(hits[0]).toEqual({
      path: "roles/developer/notes.md",
      line: 1,
      text: "alpha beta",
    });
  });

  it("falls back to scanning markdown when rg is missing", async () => {
    const repo = await fixture();
    const hits = await memorySearch(repo, {
      scope: "both",
      role: "developer",
      query: "alpha",
      runRg: async () => {
        throw Object.assign(new Error("spawn rg ENOENT"), { code: "ENOENT" });
      },
    });
    expect(hits[0]).toEqual({
      path: "roles/developer/notes.md",
      line: 1,
      text: "alpha beta",
    });
  });
});
