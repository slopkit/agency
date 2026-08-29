import type { AgentRole } from "../gitlab/labels.ts";

export type MemoryScope = "shared" | "role";
export type MemorySearchScope = MemoryScope | "both";

export function scopeRoot(scope: MemoryScope, role: AgentRole): string {
  return scope === "shared" ? "shared" : `roles/${role}`;
}

export function resolveMemoryPath(opts: {
  scope: MemoryScope;
  role: AgentRole;
  path?: string;
}): string {
  const raw = opts.path ?? "index.md";
  const rel = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!rel || raw.startsWith("/") || rel.split("/").includes("..")) {
    throw new Error(`Invalid memory path: ${opts.path ?? ""}`);
  }
  const root = scopeRoot(opts.scope, opts.role);
  const full = `${root}/${rel}`.replace(/\/+/g, "/");
  const normalized = full.split("/").filter(Boolean);
  if (normalized.includes("..") || !full.startsWith(`${root}/`)) {
    throw new Error(`Memory path escapes scope: ${opts.path}`);
  }
  return normalized.join("/");
}
