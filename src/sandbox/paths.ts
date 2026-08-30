import { join } from "node:path";

export const DEFAULT_SANDBOX_ROOT = "/var/lib/kit-agent";

/** Resolve PVC / disk root: explicit override → env → default. */
export function sandboxBaseRoot(root?: string): string {
  return root ?? process.env.KIT_AGENT_SANDBOX_ROOT ?? DEFAULT_SANDBOX_ROOT;
}

/** `{root}/{projectId}/{mrIid}` — shared across roles for one MR. */
export function mrSandboxRoot(
  projectId: string,
  mrIid: number,
  root?: string,
): string {
  return join(sandboxBaseRoot(root), projectId, String(mrIid));
}

/** `{root}/{projectId}/{mrIid}/{role}/` */
export function sandboxRoot(
  projectId: string,
  mrIid: number,
  role: string,
  root?: string,
): string {
  return join(mrSandboxRoot(projectId, mrIid, root), role);
}

/** Standard subdirs under a role sandbox. */
export function sandboxLayout(sandboxDir: string): {
  repo: string;
  wiki: string;
  data: string;
} {
  return {
    repo: join(sandboxDir, "repo"),
    wiki: join(sandboxDir, "wiki"),
    data: join(sandboxDir, "data"),
  };
}
