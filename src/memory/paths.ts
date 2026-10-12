import { ALL_KIT_ROLES, type KitRole } from "../roles.ts";

export type MemoryScope = "shared" | "role";
export type MemorySearchScope = MemoryScope | "both";

export function scopeRoot(scope: MemoryScope, role: KitRole): string {
  return scope === "shared" ? "shared" : `roles/${role}`;
}

/**
 * Every repo-rooted prefix a memory path can legitimately carry.
 *
 * `memory_list` and `memory_search` both walk from the repo root and emit
 * `relative(repo.dir, abs)`, so their paths always start with one of these.
 * `memory_search` with `scope: "both"` mixes `shared/...` and `roles/<role>/...`
 * hits in one result, and `memory_read` takes a single scope — so a returned
 * path has to describe its own scope. Recognising every known root (not just
 * the requested one) is what makes that path a valid `memory_read` input.
 */
function knownRoots(): string[] {
  return ["shared", ...ALL_KIT_ROLES.map((role) => `roles/${role}`)];
}

export function resolveMemoryPath(opts: {
  scope: MemoryScope;
  role: KitRole;
  path?: string;
}): string {
  const raw = opts.path ?? "index.md";
  let rel = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  // A path that carries a known root is already repo-rooted: honor the root it
  // names instead of re-prefixing the requested scope. This is what lets
  // `memory_read` accept every path `memory_list` / `memory_search` return —
  // read-after-list no longer double-roots to roles/<role>/roles/<role>/...,
  // and a `scope: "both"` search's `shared/...` hit still opens the shared
  // file when the caller passes `scope: "role"`. A cross-scope path is not an
  // escape: it can only name a known in-repo root, and the `..` checks below
  // still run.
  const carried = knownRoots().find(
    (candidate) => rel === candidate || rel.startsWith(`${candidate}/`),
  );
  const root = carried ?? scopeRoot(opts.scope, opts.role);
  if (carried) {
    rel = rel === carried ? "index.md" : rel.slice(carried.length + 1);
  }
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
