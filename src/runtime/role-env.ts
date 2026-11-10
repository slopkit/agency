import { memoryGroupFromEnv } from "../memory/gitlab-api.ts";

/**
 * The create-time env every daily role session forwards.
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
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *
 * A role adds what only it needs through `extra` (the guardian and janitor add
 * the scheduled commit SHA that `mr_comment` falls back to; the steward adds the
 * search key). Extras are applied last and trimmed, so a role that names one of
 * the three above deliberately gets what it asked for. Returns undefined when
 * the token and the memory group are both absent, so callers omit `env`.
 */
export function roleCreateEnv(opts: {
  /** The role's own PAT, e.g. `env.KIT_TOKEN_JANITOR`. */
  token?: string;
  /** Role-specific names to forward verbatim, trimmed, when set. */
  extra?: Record<string, string | undefined>;
  env?: NodeJS.ProcessEnv;
}): Record<string, string> | undefined {
  const env = opts.env ?? process.env;
  const out: Record<string, string> = {};
  const token = (opts.token || "").trim();
  if (token) out.GITLAB_TOKEN = token;
  const memoryGroup = memoryGroupFromEnv(env);
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  if (Object.keys(out).length === 0) return undefined;
  out.GITLAB_HOST = (env.GITLAB_HOST || "gitlab.techtailors.net").trim();
  for (const [name, value] of Object.entries(opts.extra ?? {})) {
    const trimmed = (value || "").trim();
    if (trimmed) out[name] = trimmed;
  }
  return out;
}
