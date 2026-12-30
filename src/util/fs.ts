/**
 * File-system answers the code shares: whether an error means "missing" and
 * whether a path is there.
 *
 * A missing file is an ordinary answer for memory reads, wiki backfills,
 * subscriptions and the `rg` fallback. The check lives here so each caller
 * reads the same error shape instead of carrying a copy of the cast.
 */
import { access } from "node:fs/promises";

export function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "ENOENT";
}

/**
 * Whether `path` is there, whatever its type. A path that cannot be read for
 * any reason counts as absent, which is what a call site choosing a config
 * candidate, a wiki page or a checkout means by the question.
 */
export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
