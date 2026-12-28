/**
 * File-system errors the code reads by name.
 *
 * A missing file is an ordinary answer for memory reads, wiki backfills,
 * subscriptions and the `rg` fallback. The check lives here so each caller
 * reads the same error shape instead of carrying a copy of the cast.
 */
export function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "ENOENT";
}
