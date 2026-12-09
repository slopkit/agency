/**
 * Which group memory a session uses, and where it lives.
 *
 * - `builtin`: agency's own `memory_*` tools and start-of-run digest, over the
 *   GitLab API, on `<group>/kit-memory`.
 * - `layer`: the `memory-flat-wiki` rig layer's `mem` service, mounted over MCP
 *   (`mcp__memory__*`), on `<group>/kit-memory-flat-wiki`.
 *
 * Decided once, where a session is created, from `KIT_MEMORY_LAYER_GROUPS`
 * (a comma list of groups, `*` for every group; a group-level CI variable on
 * `slopkit`, so enrolled projects' daily lanes and agency's deploy see it), and carried in the session's
 * create env as `KIT_MEMORY_BACKEND=layer`, so a running session never changes
 * memory.
 */
export type MemoryBackend = "builtin" | "layer";

export const BUILTIN_MEMORY_PROJECT = "kit-memory";
export const LAYER_MEMORY_PROJECT = "kit-memory-flat-wiki";
/** The agency layer's `KIT_MEMORY_GROUP` default (`layers/agency/default.nix`). */
export const DEFAULT_MEMORY_GROUP = "slopkit";

/** Group that owns the wiki. CI jobs set CI_PROJECT_NAMESPACE; Rig sessions have CI_PROJECT_PATH. */
export function memoryGroupFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env.KIT_MEMORY_GROUP?.trim() || env.CI_PROJECT_NAMESPACE?.trim();
  if (explicit) return explicit;
  const path = env.CI_PROJECT_PATH?.trim() ?? "";
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

/** True when `group` is in the comma list `groups`; `*` lists every group. */
export function groupOnLayer(group: string, groups: string | undefined): boolean {
  const listed = (groups ?? "")
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
  return listed.includes("*") || listed.includes(group);
}

/**
 * A session's backend: its own `KIT_MEMORY_BACKEND` when it carries one, else
 * the flag for its group. The relay's env names no group, so its sessions are
 * decided for `slopkit`, the group the agency layer defaults to.
 */
export function memoryBackendFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MemoryBackend {
  const explicit = env.KIT_MEMORY_BACKEND?.trim();
  if (explicit === "layer" || explicit === "builtin") return explicit;
  const group = memoryGroupFromEnv(env) || DEFAULT_MEMORY_GROUP;
  return groupOnLayer(group, env.KIT_MEMORY_LAYER_GROUPS) ? "layer" : "builtin";
}

/** What a created session carries for its backend: the layer is named, builtin is the default. */
export function memoryBackendCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return memoryBackendFromEnv(env) === "layer" ? { KIT_MEMORY_BACKEND: "layer" } : {};
}

/** The wiki project's path under the group: `KIT_MEMORY_PROJECT`, else the backend's. */
export function memoryProjectFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env.KIT_MEMORY_PROJECT?.trim();
  if (explicit) return explicit;
  return memoryBackendFromEnv(env) === "layer"
    ? LAYER_MEMORY_PROJECT
    : BUILTIN_MEMORY_PROJECT;
}

/** Flue's MCP server name for the mem service: its tools are `mcp__memory__*`. */
export const MEMORY_SERVER = "memory";
export const DEFAULT_MEMORY_TOOLS = ["read", "write", "search", "list"];

export type MemoryLayer = { url: string; tools: string[] };

/**
 * The mem service to mount, from the `memory-flat-wiki` layer's Flue env
 * (`MEM_MCP_URL`, `MEM_MCP_TOOLS`), or null when the session is on the
 * builtin backend or runs without the layer (the operator).
 */
export function memoryLayerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MemoryLayer | null {
  if (memoryBackendFromEnv(env) !== "layer") return null;
  const url = env.MEM_MCP_URL?.trim();
  if (!url) return null;
  const tools = (env.MEM_MCP_TOOLS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  return { url, tools: tools.length ? tools : [...DEFAULT_MEMORY_TOOLS] };
}

/** The name Flue gives a mem tool (`mcp__<server>__<tool>`). */
export function memoryToolName(tool: string): string {
  return `mcp__${MEMORY_SERVER}__${tool}`;
}

/**
 * The session the mem service logs reads under: the rig session id, which
 * rig gives every session service, so the memory test bench can join reads to
 * the session's transcript; one key per MR role when it is absent.
 */
export function memorySessionKey(opts: {
  projectId: string;
  mrIid: number;
  role: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = opts.env ?? process.env;
  return env.RIG_SESSION_ID?.trim() ||
    `agency-${opts.projectId}-${opts.mrIid}-${opts.role}`;
}
