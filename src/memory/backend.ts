/**
 * Which group memory a session uses, and where it lives.
 *
 * - `builtin`: agency's own `memory_*` tools and start-of-run digest, over the
 *   GitLab API, on `<group>/kit-memory`.
 * - `layer`: rig's `memory` layer's `mem` service, mounted over MCP
 *   (`mcp__memory__*`), on `<group>/kit-memory-flat-wiki`, and its `mem-ask`
 *   service (`mcp__memory-ask__ask`) when the session holds an ask token.
 *
 * Decided once, where a session is created, from `KIT_MEMORY_LAYER_GROUPS`
 * (a comma list of groups, `*` for every group; a group-level CI variable on
 * `slopkit`, so enrolled projects' daily lanes and agency's deploy see it), and carried in the session's
 * create env as `KIT_MEMORY_BACKEND=layer`, so a running session never changes
 * memory. On the layer, the session's project picks the memory system
 * (`MemorySystem`, below).
 */
import { commaListIncludes, projectListIncludes } from "../util/comma-list.ts";
import { forgeKindFromEnv } from "../forge/from-env.ts";

export type MemoryBackend = "builtin" | "layer";

/** True when the session's forge is GitHub (`KIT_FORGE=github`). */
export function memoryOnGitHub(env: NodeJS.ProcessEnv = process.env): boolean {
  return forgeKindFromEnv(env) === "github";
}

/**
 * Whether the builtin memory can serve a session on this forge. On GitLab it
 * always can: the relay creates `<group>/kit-memory` when it is missing. On
 * GitHub it lives in `<org>/agency-memory`, which the App cannot create; the
 * relay names the org in `KIT_MEMORY_GROUP` only once that repo exists
 * (`src/tenants/memory-repo.ts`). Without it the session mounts no memory
 * tools and its instructions name none, because every `memory_*` call would
 * fail on every wake.
 */
export function builtinMemoryOnForge(
  forge: "gitlab" | "github",
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return forge === "gitlab" || Boolean(env.KIT_MEMORY_GROUP?.trim());
}

/** The memory repo in a GitHub organisation or account. */
export const GITHUB_MEMORY_REPO = "agency-memory";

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
  return commaListIncludes(groups, group, { wildcard: true });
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

/**
 * Which memory system the layer's mem service runs: `flat-wiki` (the group
 * wiki, `<group>/kit-memory-flat-wiki`) or `tiered` (mem's tiered notes,
 * `<group>/kit-memory-tiered`). Only meaningful on the layer backend.
 *
 * Decided at session create, per project, from `KIT_MEMORY_TIERED_PROJECTS`
 * (a comma list of `group/project` paths), and carried in the create env as
 * `KIT_MEMORY_SYSTEM=tiered` next to `KIT_MEMORY_BACKEND=layer`. Absent is
 * flat-wiki. The run timeline, the steward's page and agency's own wiki writes
 * stay on the flat wiki either way (`memoryProjectFromEnv`).
 *
 * The list is read where the session is created: the relay (forwarded by
 * `deploy.nix`) and each daily lane, from its project's CI variables. Removing
 * a project from it changes only sessions created afterwards; a session
 * created tiered stays tiered until it is wiped.
 */
export type MemorySystem = "flat-wiki" | "tiered";

/**
 * Roles that stay on the flat wiki on a tiered project, because their output
 * is a flat-wiki page something else reads, or because they run no mem service:
 *
 * - `steward`: writes `roles/steward/daily/<date>.md`, which
 *   `scripts/assert-steward-page.ts` polls for.
 * - `indexer`: its output is `shared/projects/<slug>/` (index, history, the
 *   row in `shared/projects/index.md`), next to the code map and `meta.md` the
 *   `kit:indexer-map` job writes there (`src/cli/indexer-map.ts`), and every
 *   role's brief points at that page (`src/indexer/prompt.ts`).
 * - `operator`: OpenCode; its `memory-*` adapters call its mem service (rig
 *   `memory-services`, `flake.nix` check `agency-memory-layer`), which serves
 *   the flat wiki.
 */
export const FLAT_WIKI_ROLES: ReadonlySet<string> = new Set([
  "steward",
  "indexer",
  "operator",
]);

/** True when `projectPath` is in the comma list `projects` (exact `group/project`). */
export function projectOnTiered(
  projectPath: string | undefined,
  projects: string | undefined,
): boolean {
  return projectListIncludes(projects, projectPath);
}

/**
 * A session's memory system: its own `KIT_MEMORY_SYSTEM` when it carries a
 * valid one, else `tiered` when the backend is the layer and `CI_PROJECT_PATH`
 * is in `KIT_MEMORY_TIERED_PROJECTS`, else `flat-wiki`.
 */
export function memorySystemFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MemorySystem {
  const explicit = env.KIT_MEMORY_SYSTEM?.trim();
  if (explicit === "flat-wiki" || explicit === "tiered") return explicit;
  return memoryBackendFromEnv(env) === "layer" &&
      projectOnTiered(env.CI_PROJECT_PATH, env.KIT_MEMORY_TIERED_PROJECTS)
    ? "tiered"
    : "flat-wiki";
}

/**
 * What a created session carries for its memory: the layer is named, builtin
 * is the default; `KIT_MEMORY_SYSTEM=tiered` rides with the layer when the
 * session's project (`projectPath`, else the creator's `CI_PROJECT_PATH`, as a
 * daily lane has) is listed and the role is not in `FLAT_WIKI_ROLES`. Only the
 * project, the role and the list decide: a `KIT_MEMORY_SYSTEM` in the
 * creator's own env is its own session's system, not the created one's.
 */
export function memoryBackendCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
  opts: { projectPath?: string; role?: string } = {},
): Record<string, string> {
  if (memoryBackendFromEnv(env) !== "layer") return {};
  const out: Record<string, string> = { KIT_MEMORY_BACKEND: "layer" };
  if (opts.role && FLAT_WIKI_ROLES.has(opts.role)) return out;
  const projectPath = opts.projectPath?.trim() || env.CI_PROJECT_PATH;
  const system = memorySystemFromEnv({
    ...env,
    KIT_MEMORY_SYSTEM: undefined,
    KIT_MEMORY_BACKEND: "layer",
    CI_PROJECT_PATH: projectPath,
  });
  if (system === "tiered") out.KIT_MEMORY_SYSTEM = "tiered";
  return out;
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
/** mem's flat-wiki tools. */
export const DEFAULT_MEMORY_TOOLS = ["read", "write", "grep", "list"];
/**
 * The mem tools an indexer session mounts. Its write is agency's checked write
 * tool, mounted under the same name, so raw `write` never sits beside it.
 */
export const INDEXER_MEMORY_TOOLS = ["read", "grep", "list"];
/** mem's tiered tools. */
export const TIERED_MEMORY_TOOLS = [
  "write",
  "supersede",
  "forget",
  "recall",
  "grep",
  "log",
  "timeline",
  "history",
];

/**
 * Flue's MCP server name for the memory layer's `ask` service (rig
 * `layers/memory-services/ask.mjs`): its one tool is `mcp__memory-ask__ask`, answered
 * by a shared memory-ask session that has read the whole shared memory.
 */
export const MEMORY_ASK_SERVER = "memory-ask";
export const MEMORY_ASK_TOOLS = ["ask"];

export type MemoryLayer = {
  url: string;
  tools: string[];
  system: MemorySystem;
  /** The `ask` service (`MEM_ASK_MCP_URL`), or null when the layer has none or the session no `MEM_ASK_TOKEN`. */
  askUrl: string | null;
};

/**
 * The mem service to mount, from rig's `memory` layer's Flue env, or the
 * operator's OpenCode env (`MEM_MCP_URL`, and `MEM_ASK_MCP_URL` for `ask`),
 * or null when the session is on the builtin backend or runs without the
 * services. The
 * tools are the system's: the service serves `tiered` only when the session
 * was created with `KIT_MEMORY_SYSTEM=tiered` (rig `layers/memory-services/mem-env.sh`), so the
 * session reads that value alone, never the project list, and the two cannot
 * disagree.
 */
export function memoryLayerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MemoryLayer | null {
  if (memoryBackendFromEnv(env) !== "layer") return null;
  const url = env.MEM_MCP_URL?.trim();
  if (!url) return null;
  const system: MemorySystem =
    env.KIT_MEMORY_SYSTEM?.trim() === "tiered" ? "tiered" : "flat-wiki";
  const tools = system === "tiered" ? TIERED_MEMORY_TOOLS : DEFAULT_MEMORY_TOOLS;
  // Without the token `ask` can only answer that it is not configured, so a
  // session without one does not mount it.
  const askUrl = (env.MEM_ASK_TOKEN?.trim() && env.MEM_ASK_MCP_URL?.trim()) || null;
  return { url, tools: [...tools], system, askUrl };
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
