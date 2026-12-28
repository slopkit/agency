import { DEFAULT_GITLAB_HOST } from "../gitlab/env.ts";
import { forgeKindFromEnv } from "../forge/from-env.ts";
import { GITHUB_WEB_URL } from "../github/http.ts";
import { memoryBackendCreateEnv, memoryGroupFromEnv } from "../memory/backend.ts";
import { askCreateEnv } from "./ask-env.ts";
import { feedbackCreateEnv } from "./feedback-env.ts";
import { memoryAskCreateEnv } from "./memory-ask-env.ts";
import { quickpageCreateEnv } from "./quickpage-env.ts";
import { roleTokenInBag } from "./rig-tokens.ts";

/**
 * The create-time env a created session forwards.
 *
 * A scheduled CI job holds its role's per-role PAT and the memory group, so it
 * forwards them on session create instead of relying on the shared Rig runtime
 * env (which maps `KIT_TOKEN_<ROLE>` only when the var is present there, which
 * it is not for these roles):
 *
 *   - `GITLAB_TOKEN` — the role PAT from `KIT_TOKEN_<ROLE>`, passed in as
 *     `token`. Without it every tool that needs GitLab fails with "No GitLab
 *     token".
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, from the
 *     shared `memoryGroupFromEnv` rule (`KIT_MEMORY_GROUP`, then
 *     `CI_PROJECT_NAMESPACE`, then the dirname of `CI_PROJECT_PATH`). Rig
 *     sessions do not inherit the CI job env, so `memory_write` has no target
 *     without it.
 *   - `KIT_MEMORY_BACKEND` — `layer` when the group is in
 *     `KIT_MEMORY_LAYER_GROUPS` (`memoryBackendFromEnv`; a group-level variable
 *     on `slopkit`, which the daily lanes in enrolled projects see): the session mounts
 *     rig's `memory` layer and writes `kit-memory-flat-wiki`. Absent
 *     otherwise, which is the built-in memory. With it, the `ask` forwards
 *     (`memoryAskCreateEnv`: `MEM_ASK_TOKEN`, `MEM_ASK_RUNTIME_URL`) when the
 *     relay holds a token.
 *   - `KIT_MEMORY_SYSTEM` — `tiered` with the layer when the session's project
 *     (`projectPath`, else the creator's `CI_PROJECT_PATH`, which a daily lane
 *     has) is in `KIT_MEMORY_TIERED_PROJECTS` and `role` is not one of the
 *     flat-wiki roles (`memoryBackendCreateEnv`, `FLAT_WIKI_ROLES`).
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *
 * Every session also gets the quickpage forwards (`quickpageCreateEnv`) when the
 * relay holds them, so any role can publish a page, what `ask` needs
 * (`askCreateEnv`) when the relay holds its token, and the Mob key
 * (`feedbackCreateEnv`) when its project (`projectPath`, else the creator's
 * `CI_PROJECT_PATH`) opted in to SlopKit feedback.
 *
 * A role adds what only it needs through `extra` (the guardian and janitor add
 * the scheduled commit SHA that `mr_comment` falls back to; the steward adds the
 * search key). Extras are applied last and trimmed, so a role that names one of
 * the three above deliberately gets what it asked for. A session with nothing to
 * forward never gets the extras either.
 *
 * A role with a Rig child token (`RIG_TOKEN_<ROLE>`, `rig-tokens.ts`) gets its
 * PAT from that token's secret bag, so `GITLAB_TOKEN` (and `GITHUB_TOKEN`) is
 * never forwarded for it, and the role counts as credentialed for
 * `emptyAnswer` whether or not `token` is set here.
 *
 * `emptyAnswer` is required because the two callers answer "no PAT" differently
 * and the difference is invisible at the call site: the relay's trigger path
 * sends no env at all for a role whose PAT is unset, even when the memory group
 * resolves, while a daily lane still reaches the wiki and the instance. A
 * default would let a new caller inherit the wrong answer silently.
 */
export function roleCreateEnv(opts: {
  /** The session's role; the flat-wiki roles never get the tiered system. */
  role: string;
  /**
   * The session's `group/project`, when the creator's own `CI_PROJECT_PATH` is
   * not it (the relay, which reads it off the webhook).
   */
  projectPath?: string;
  /** The role's own PAT, e.g. `env.KIT_TOKEN_JANITOR`. */
  token?: string;
  /** Role-specific names to forward verbatim, trimmed, when set. */
  extra?: Record<string, string | undefined>;
  env?: NodeJS.ProcessEnv;
  /**
   * What a session with no PAT receives. `"omit-env"` is the relay's answer for
   * a triggered MR-role session: nothing at all, so no credential-less session
   * is created with a partial env. `"group-and-host"` is a daily lane's answer:
   * the memory group and the instance host, which need no PAT of their own.
   */
  emptyAnswer: "omit-env" | "group-and-host";
}): Record<string, string> | undefined {
  const env = opts.env ?? process.env;
  const out: Record<string, string> = {};
  // The bag supplies the PAT: forward none, but build the rest of the env.
  const bagged = roleTokenInBag(opts.role, env);
  const token = bagged ? "" : (opts.token || "").trim();
  if (token) out.GITLAB_TOKEN = token;
  if (!token && !bagged && opts.emptyAnswer === "omit-env") return undefined;
  const memoryGroup = memoryGroupFromEnv(env);
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  if (Object.keys(out).length === 0 && !bagged) return undefined;
  const memoryEnv = memoryBackendCreateEnv(env, {
    role: opts.role,
    ...(opts.projectPath ? { projectPath: opts.projectPath } : {}),
  });
  Object.assign(out, memoryEnv, memoryAskCreateEnv(memoryEnv, env));
  out.GITLAB_HOST = (env.GITLAB_HOST || DEFAULT_GITLAB_HOST).trim();
  if (forgeKindFromEnv(env) === "github") {
    // The tools act on GitHub. Rig still reads its clone credential from
    // GITLAB_TOKEN and sends it as Basic auth to GITLAB_HOST, so both name
    // the GitHub host and token as well.
    out.KIT_FORGE = "github";
    out.GITLAB_HOST = new URL(env.KIT_FORGE_WEB_URL?.trim() || GITHUB_WEB_URL).host;
    if (token) out.GITHUB_TOKEN = token;
    const repo = opts.projectPath || env.GITHUB_REPOSITORY?.trim();
    if (repo) out.GITHUB_REPOSITORY = repo;
    if (env.GITHUB_API_URL?.trim()) out.GITHUB_API_URL = env.GITHUB_API_URL.trim();
  }
  if (env.KIT_IDENTITY_MODE?.trim()) {
    out.KIT_IDENTITY_MODE = env.KIT_IDENTITY_MODE.trim();
  }
  Object.assign(out, quickpageCreateEnv(env), askCreateEnv(env));
  Object.assign(
    out,
    feedbackCreateEnv(opts.projectPath ?? env.CI_PROJECT_PATH, env),
  );
  for (const [name, value] of Object.entries(opts.extra ?? {})) {
    const trimmed = (value || "").trim();
    if (trimmed) out[name] = trimmed;
  }
  return out;
}

/** The role's own PAT from `KIT_TOKEN_<ROLE>`, trimmed, or "". */
export function roleToken(env: NodeJS.ProcessEnv, role: string): string {
  return (env[`KIT_TOKEN_${role.toUpperCase()}`] || "").trim();
}

/**
 * Require a daily lane's own PAT before it starts work that cannot finish.
 *
 * `kit:ensure-identities` mints `KIT_TOKEN_<ROLE>` on the default branch; a
 * missing one is a named configuration error, not a session that quietly acts
 * as the bot.
 */
export function assertRoleToken(
  role: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!roleToken(env, role)) {
    throw new Error(
      `KIT_TOKEN_${role.toUpperCase()} is not set; run kit:ensure-identities on the default branch first`,
    );
  }
}
