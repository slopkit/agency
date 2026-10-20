import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { KitRole } from "../roles.ts";
import { formatMemoryDigest } from "./digest.ts";
import { memoryCheckoutDir } from "./repo.ts";

function readIfExistsSync(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Sync peek of an existing `.kit-memory` checkout (no network). */
export function peekMemoryDigest(
  role: KitRole,
  projectRoot?: string,
): string {
  const dir = memoryCheckoutDir(projectRoot);
  return formatMemoryDigest({
    sharedIndex: readIfExistsSync(join(dir, "shared/index.md")),
    roleIndex: readIfExistsSync(join(dir, `roles/${role}/index.md`)),
    timeline: readIfExistsSync(join(dir, `roles/${role}/timeline.md`)),
  });
}
