import { mkdir, rm } from "node:fs/promises";
import { mrSandboxRoot, sandboxLayout } from "./paths.ts";

/** Create repo/, wiki/, data/ under a role sandbox. */
export async function ensureSandboxLayout(sandboxDir: string): Promise<void> {
  const layout = sandboxLayout(sandboxDir);
  await mkdir(layout.repo, { recursive: true });
  await mkdir(layout.wiki, { recursive: true });
  await mkdir(layout.data, { recursive: true });
}

/** `rm -rf` the entire MR sandbox tree (all roles + markers). */
export async function wipeMrSandboxes(
  projectId: string,
  mrIid: number,
  root?: string,
): Promise<void> {
  await rm(mrSandboxRoot(projectId, mrIid, root), {
    recursive: true,
    force: true,
  });
}
