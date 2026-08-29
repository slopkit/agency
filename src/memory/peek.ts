import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRole } from "../gitlab/labels.ts";
import { formatMemoryDigest } from "./digest.ts";
import { memoryConfigFromEnv } from "./gitlab-api.ts";
import { ensureMemoryRepo, memoryCheckoutDir } from "./repo.ts";

function readIfExistsSync(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Sync peek of an existing `.kit-memory` checkout (no network). */
export function peekMemoryDigest(
  role: AgentRole,
  projectRoot?: string,
): string {
  const dir = memoryCheckoutDir(projectRoot);
  return formatMemoryDigest({
    sharedIndex: readIfExistsSync(join(dir, "shared/index.md")),
    roleIndex: readIfExistsSync(join(dir, `roles/${role}/index.md`)),
    timeline: readIfExistsSync(join(dir, `roles/${role}/timeline.md`)),
  });
}

/** Ensure/pull kit-memory before Flue so peekMemoryDigest can see pages. */
export async function prewarmMemoryRepo(role: AgentRole): Promise<void> {
  const cfg = memoryConfigFromEnv();
  if (!cfg) return;
  await ensureMemoryRepo({ cfg, role });
}
