/**
 * The memory-wiki address of a project's knowledge base.
 *
 * The memory project is one git repository shared by every project the agency
 * serves, so a project's pages need a name that is stable, derived, and cannot
 * collide with another project's. A GitLab project path is `group/subgroup/name`;
 * nesting is flattened with `--` because a directory per group would make the
 * tree mirror GitLab for no reading benefit, and a slug is what a page path and
 * a registry row can carry.
 */

const SLUG_SEPARATOR = "--";

/**
 * The slug for a project path. Lowercase because GitLab paths are
 * case-insensitive; every character outside `[a-z0-9._-]` becomes `-` so a path
 * that survived a rename (or a project with a space) still produces a legal
 * file name. Empty segments are dropped, so `slopkit//agency/` and
 * `slopkit/agency` name the same project.
 */
export function projectSlug(projectPath: string): string {
  const segments = projectPath
    .trim()
    .toLowerCase()
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    throw new Error(`Cannot derive a slug from an empty project path: "${projectPath}"`);
  }
  const flattened = segments.join(SLUG_SEPARATOR);
  const cleaned = flattened
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{3,}/g, SLUG_SEPARATOR)
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!cleaned) {
    throw new Error(`Cannot derive a slug from project path: "${projectPath}"`);
  }
  return cleaned;
}

/** Where a project's knowledge pages live, relative to the `shared` scope. */
export function projectRoot(projectPath: string): string {
  return `projects/${projectSlug(projectPath)}`;
}

/** The page every role's brief points at. */
export function projectIndexPath(projectPath: string): string {
  return `${projectRoot(projectPath)}/index.md`;
}

/** The registry of project knowledge bases. */
export const PROJECT_REGISTRY_PATH = "projects/index.md";

/** The page a project's map job writes last: extractor, server, commit, hashes. */
export function projectMetaPath(projectPath: string): string {
  return `${projectRoot(projectPath)}/meta.md`;
}

/** A retired entry's one-line trail, naming the revision that held the old text. */
export function projectHistoryPath(projectPath: string): string {
  return `${projectRoot(projectPath)}/history.md`;
}

/** Human-owned notes beside a machine-owned page. The indexer never writes it. */
export function projectNotesPath(projectPath: string): string {
  return `${projectRoot(projectPath)}/notes.md`;
}

/** The project a memory page belongs to, when the path names one. */
export function projectFromMemoryPath(
  path: string,
): { slug: string; page: string } | null {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  const rooted = normalized.startsWith("shared/")
    ? normalized.slice("shared/".length)
    : normalized;
  const match = /^projects\/([^/]+)\/(.+)$/.exec(rooted);
  if (!match) return null;
  return { slug: match[1]!, page: match[2]! };
}
