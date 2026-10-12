import type { KitRole } from "../roles.ts";

export type MemoryScope = "shared" | "role";
export type MemorySearchScope = MemoryScope | "both";

export function scopeRoot(scope: MemoryScope, role: KitRole): string {
  return scope === "shared" ? "shared" : `roles/${role}`;
}

export function resolveMemoryPath(opts: {
  scope: MemoryScope;
  role: KitRole;
  path?: string;
}): string {
  const root = scopeRoot(opts.scope, opts.role);
  const raw = opts.path ?? "index.md";
  let rel = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  // memory_list / memory_search return repo-rooted paths that already carry the
  // scope root; treat them the same as the scope-relative form so read-after-list
  // does not double-root to roles/<role>/roles/<role>/... and ENOENT.
  if (rel === root) rel = "index.md";
  else if (rel.startsWith(`${root}/`)) rel = rel.slice(root.length + 1);
  if (!rel || raw.startsWith("/") || rel.split("/").includes("..")) {
    throw new Error(`Invalid memory path: ${opts.path ?? ""}`);
  }
  const full = `${root}/${rel}`.replace(/\/+/g, "/");
  const normalized = full.split("/").filter(Boolean);
  if (normalized.includes("..") || !full.startsWith(`${root}/`)) {
    throw new Error(`Memory path escapes scope: ${opts.path}`);
  }
  return normalized.join("/");
}
