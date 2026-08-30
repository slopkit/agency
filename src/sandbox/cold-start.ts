import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mrSandboxRoot } from "./paths.ts";

/** Marker path under the MR sandbox root. */
export function coldStartHintPath(
  projectId: string,
  mrIid: number,
  root?: string,
): string {
  return join(mrSandboxRoot(projectId, mrIid, root), ".cold-start");
}

/** Mark that the next agent wake should explain a prior wipe (e.g. MR reopen). */
export function markColdStartHint(
  projectId: string,
  mrIid: number,
  root?: string,
): void {
  const path = coldStartHintPath(projectId, mrIid, root);
  mkdirSync(mrSandboxRoot(projectId, mrIid, root), { recursive: true });
  writeFileSync(path, "1\n", "utf8");
}

/** True once; removes the marker. Worker calls this on wake. */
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
