import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Marker path under the MR sandbox root (Task 4 reuses / expands). */
export function coldStartHintPath(
  projectId: string,
  mrIid: number,
  root?: string,
): string {
  const base = root ??
    process.env.KIT_AGENT_SANDBOX_ROOT ??
    "/var/lib/kit-agent";
  return join(base, projectId, String(mrIid), ".cold-start");
}

/** Mark that the next agent wake should explain a prior wipe (e.g. MR reopen). */
export function markColdStartHint(
  projectId: string,
  mrIid: number,
  root?: string,
): void {
  const path = coldStartHintPath(projectId, mrIid, root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "1\n", "utf8");
}

/** True once; removes the marker. Task 4 worker will call this on wake. */
export function consumeColdStartHint(
  projectId: string,
  mrIid: number,
  root?: string,
): boolean {
  const path = coldStartHintPath(projectId, mrIid, root);
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}
