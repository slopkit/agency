import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type KitFrontmatter, serializeFrontmatter } from "./frontmatter.ts";

export type SyncPullFile = {
  relativePath: string;
  frontmatter: KitFrontmatter;
  body: string;
  notes?: string;
};

export type SyncPullResult = {
  written: string[];
  conflicts: string[];
};

/**
 * Write GitLab → fs mirrors under projectRoot.
 * Conflict detection (dirty git) is reserved; v1 always writes.
 */
export async function syncPull(
  projectRoot: string,
  files: SyncPullFile[],
): Promise<SyncPullResult> {
  const written: string[] = [];
  for (const file of files) {
    const path = join(projectRoot, file.relativePath);
    await mkdir(dirname(path), { recursive: true });
    const content = serializeFrontmatter(
      { ...file.frontmatter, synced_at: new Date().toISOString() },
      file.body,
    );
    await writeFile(path, content, "utf8");
    written.push(path);
    if (file.notes !== undefined) {
      const notesPath = join(dirname(path), "notes.md");
      await writeFile(notesPath, file.notes, "utf8");
      written.push(notesPath);
    }
  }
  return { written, conflicts: [] };
}
