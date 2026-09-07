import { type KitFrontmatter, parseFrontmatter } from "./frontmatter.ts";
import type { SyncPushItem, SyncPushResult } from "./push.ts";

export type CollectRemoteRepo = {
  listTree: (
    path: string,
    ref: string,
  ) => Promise<Array<{ path: string; type: string }>>;
  getFile: (filePath: string, ref: string) => Promise<string | null>;
};

const SLOPKIT_ROOTS = [".slopkit/specs", ".slopkit/plans"];

/**
 * Collect .slopkit plan/spec markdown from a GitLab tree at `ref`.
 */
export async function collectPushItemsFromRepo(
  opts: CollectRemoteRepo & { ref: string },
): Promise<SyncPushResult> {
  const items: SyncPushItem[] = [];
  for (const root of SLOPKIT_ROOTS) {
    const entries = await opts.listTree(root, opts.ref);
    for (const entry of entries) {
      if (entry.type !== "blob" || !entry.path.endsWith(".md")) continue;
      const md = await opts.getFile(entry.path, opts.ref);
      if (md == null) continue;
      const parsed: { frontmatter: KitFrontmatter; body: string } =
        parseFrontmatter(md);
      items.push({
        path: entry.path,
        frontmatter: parsed.frontmatter,
        body: parsed.body,
      });
    }
  }
  return { items, conflicts: [] };
}
