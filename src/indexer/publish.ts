/**
 * The map job's publishing rules, separated from the process it runs in.
 *
 * A daily job that rewrites a page every day is a diff nobody reads. The gate is
 * the commit the last map was built from: an unchanged tree costs one comparison
 * and produces no commit, which is also what keeps the wiki's history meaningful.
 */
import type { MapPage } from "./map.ts";
import { projectRoot } from "./slug.ts";

export type PublishTarget = { path: string; content: string };

/** The commit a `meta.md` records, or null when it records none. */
export function metaCommit(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  const match = /^-[ \t]*commit:[ \t]*`?([0-9a-f]{7,40})`?[ \t]*$/im.exec(markdown);
  return match ? match[1]! : null;
}

/**
 * Whether this run writes. `force` exists for a manual survey and for the first
 * run after a retry template change; without it, a tree that has not moved is a
 * run that does nothing.
 */
export function shouldRebuild(opts: {
  previousCommit: string | null;
  currentCommit: string;
  force?: boolean;
}): { rebuild: boolean; reason: string } {
  if (opts.force) return { rebuild: true, reason: "forced" };
  if (!opts.previousCommit) return { rebuild: true, reason: "no previous map" };
  if (opts.previousCommit === opts.currentCommit) {
    return { rebuild: false, reason: `already built from ${opts.currentCommit}` };
  }
  return {
    rebuild: true,
    reason: `${opts.previousCommit} -> ${opts.currentCommit}`,
  };
}

/** Memory paths for the map's pages, under the project's own directory. */
export function publishTargets(
  projectPath: string,
  pages: readonly MapPage[],
  meta: string,
): PublishTarget[] {
  const root = projectRoot(projectPath);
  return [
    ...pages.map((page) => ({ path: `${root}/${page.path}`, content: page.content })),
    { path: `${root}/meta.md`, content: meta },
  ];
}

/**
 * `meta.md` for the job's own bookkeeping. The knowledge page's front matter is
 * the agent's; this one is the machine's, and it is what the gate reads.
 */
export function renderPublishMeta(opts: {
  commit: string;
  generated: string;
  extractor: string;
  server?: string;
  files: number;
  symbols: number;
  modules: number;
  fallbackFiles?: number;
}): string {
  return [
    "# Map metadata",
    "",
    `- commit: \`${opts.commit}\``,
    `- generated: ${opts.generated}`,
    `- extractor: ${opts.extractor}`,
    ...(opts.server ? [`- server: ${opts.server}`] : []),
    `- files: ${opts.files}`,
    `- symbols: ${opts.symbols}`,
    `- modules: ${opts.modules}`,
    ...(opts.fallbackFiles
      ? [`- fallback-files: ${opts.fallbackFiles} (scanned, not resolved)`]
      : []),
    "",
    "Written by the map job. Do not edit: the next run replaces it.",
    "",
  ].join("\n");
}
