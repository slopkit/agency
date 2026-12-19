import { type KitFrontmatter, parseFrontmatter } from "./frontmatter.ts";
import { isMirrorPath, MIRROR_ROOTS } from "./paths.ts";
import type { SyncPushItem, SyncPushResult } from "./push.ts";

export type CollectRemoteRepo = {
  listTree: (
    path: string,
    ref: string,
  ) => Promise<Array<{ path: string; type: string }>>;
  getFile: (filePath: string, ref: string) => Promise<string | null>;
};

export type CollectPushOptions = CollectRemoteRepo & {
  ref: string;
  /**
   * Paths this push changed, in repository-relative form.
   *
   * When given, the walk is skipped entirely if none is a mirror markdown
   * file, and every collected item carries `changed` so apply-push writes only
   * the files the push touched while still seeing ownership across the tree.
   */
  changedPaths?: readonly string[];
};

/**
 * Collect .slopkit plan/spec markdown from a GitLab tree at `ref`.
 */
export async function collectPushItemsFromRepo(
  opts: CollectPushOptions,
): Promise<SyncPushResult> {
  let changed: Set<string> | null = null;
  if (opts.changedPaths !== undefined) {
    const mirrorPaths = opts.changedPaths.filter(isMirrorPath);
    if (mirrorPaths.length === 0) return { items: [] };
    changed = new Set(mirrorPaths);
  }

  const items: SyncPushItem[] = [];
  for (const root of MIRROR_ROOTS) {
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
        ...(changed ? { changed: changed.has(entry.path) } : {}),
      });
    }
  }
  return { items };
}
