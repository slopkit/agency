/**
 * Membership in a comma-separated config list.
 *
 * Several env-driven lists (`KIT_MEMORY_LAYER_GROUPS`,
 * `KIT_MEMORY_TIERED_PROJECTS`, `KIT_FEEDBACK_PROJECTS`) are comma lists of
 * names; a shared rule keeps trimming and empty entries from drifting between
 * them. `wildcard` accepts `*` as "every value", which only the group and
 * feedback lists allow today.
 */
export function commaListIncludes(
  list: string | undefined,
  value: string,
  opts: { wildcard?: boolean } = {},
): boolean {
  const items = (list ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (opts.wildcard && items.includes("*")) return true;
  return items.includes(value);
}

/** Whether a trimmed project path is in a comma-list config value. */
export function projectListIncludes(
  list: string | undefined,
  projectPath: string | undefined,
  opts: { wildcard?: boolean } = {},
): boolean {
  const path = (projectPath ?? "").trim();
  if (!path) return false;
  return commaListIncludes(list, path, opts);
}
