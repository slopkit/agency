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
 * hits in one result, and `memory_read` takes a single scope — so a carried
 * root has to be recognised rather than re-prefixed.
 */
const SHARED_ROOT = "shared";
const KNOWN_ROOTS: readonly string[] = [
  SHARED_ROOT,
  ...ALL_KIT_ROLES.map((role) => `roles/${role}`),
];

/**
 * Roots a caller may reach. `shared` is readable from either scope. Role
 * directories are private: `role` scope reaches only the running role's own
 * directory, and `shared` scope reaches no role directory at all — the design
 * keeps `role` → `roles/<running-role>/` only
 * (`docs/superpowers/specs/2026-08-29-agent-memory-wiki-design.md`). Letting a
 * `roles/<other>/...` path through would turn a path hint into cross-role read
 * *and write* access, so it is rejected instead.
 */
function reachableRoots(scope: MemoryScope, role: KitRole): string[] {
  return scope === "shared" ? [SHARED_ROOT] : [SHARED_ROOT, `roles/${role}`];
}

export function resolveMemoryPath(opts: {
  scope: MemoryScope;
  role: KitRole;
  path?: string;
}): string {
  const raw = opts.path ?? "index.md";
  let rel = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  // A path that carries a root the caller may reach is already repo-rooted:
  // honor the root it names instead of re-prefixing the requested scope. This
  // is what lets `memory_read` take every path `memory_list` / `memory_search`
  // return — read-after-list no longer double-roots to
  // roles/<role>/roles/<role>/..., and a `scope: "both"` search's `shared/...`
  // hit still opens the shared file under `scope: "role"`.
  const carried = KNOWN_ROOTS.find(
    (candidate) => rel === candidate || rel.startsWith(`${candidate}/`),
  );
  if (carried && !reachableRoots(opts.scope, opts.role).includes(carried)) {
    throw new Error(`Memory path escapes scope: ${opts.path}`);
  }
  const root = carried ?? scopeRoot(opts.scope, opts.role);
  if (carried) {
    rel = rel === carried ? "index.md" : rel.slice(carried.length + 1);
  }
  if (!rel || raw.startsWith("/") || rel.split("/").includes("..")) {
    throw new Error(`Invalid memory path: ${opts.path ?? ""}`);
  }
  const full = `${root}/${rel}`.replace(/\/+/g, "/");
  const normalized = full.split("/").filter((s) => s && s !== ".");
  if (normalized.includes("..") || !full.startsWith(`${root}/`)) {
    throw new Error(`Memory path escapes scope: ${opts.path}`);
  }
  return normalized.join("/");
}
