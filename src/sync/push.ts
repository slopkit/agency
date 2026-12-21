import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { type KitFrontmatter, parseFrontmatter } from "./frontmatter.ts";
import { plansRoot, specsRoot } from "./paths.ts";

export type SyncPushItem = {
  path: string;
  frontmatter: KitFrontmatter;
  body: string;
  /**
   * Whether this push changed the file. Absent means the caller has no range
   * information and every item is eligible; false keeps the item in ownership
   * grouping without considering it for a write.
   */
  changed?: boolean;
};

export type SyncPushResult = {
  items: SyncPushItem[];
};

async function walkMarkdownFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...await walkMarkdownFiles(path));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(path);
    }
  }
  return out;
}

/**
 * Collect local .slopkit plan/spec markdown for fs → GitLab sync.
 * Webhook upsert uses collect-remote + apply-push; this stays for CLI smoke.
 */
export async function collectPushItems(
  projectRoot: string,
): Promise<SyncPushResult> {
  const roots = [specsRoot(projectRoot), plansRoot(projectRoot)];
  const items: SyncPushItem[] = [];
  for (const root of roots) {
    const files = await walkMarkdownFiles(root);
    for (const path of files) {
      const info = await stat(path);
      if (!info.isFile()) continue;
      const md = await readFile(path, "utf8");
      const { frontmatter, body } = parseFrontmatter(md);
      items.push({ path, frontmatter, body });
    }
  }
  return { items };
}

export function syncPush(projectRoot: string): Promise<SyncPushResult> {
  return collectPushItems(projectRoot);
}
