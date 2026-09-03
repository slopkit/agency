const hints = new Set<string>();

function key(projectId: string, mrIid: number): string {
  return `${projectId}:${mrIid}`;
}

/** Mark that the next agent wake should explain a prior wipe (e.g. MR reopen). */
export function markColdStartHint(projectId: string, mrIid: number): void {
  hints.add(key(projectId, mrIid));
}

/** True once; removes the marker. */
export function consumeColdStartHint(projectId: string, mrIid: number): boolean {
  const k = key(projectId, mrIid);
  if (!hints.has(k)) return false;
  hints.delete(k);
  return true;
}

/** Test helper. */
export function clearColdStartHints(): void {
  hints.clear();
}
