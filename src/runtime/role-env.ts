/**
 * The create-time env every daily role session forwards.
 *
 * A scheduled CI job holds its role's per-role PAT and the memory group, so it
 * forwards them on session create instead of relying on the shared Rig runtime
 * env (which maps `KIT_TOKEN_<ROLE>` only when the var is present there, which
 * it is not for these roles):
 *
 *   - `KIT_TOKEN_<ROLE>` → `GITLAB_TOKEN` — the role PAT. Without it every tool
 *     that needs GitLab fails with "No GitLab token".
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, derived from
 *     `KIT_MEMORY_GROUP` or the CI job's `CI_PROJECT_NAMESPACE`. Rig sessions do
 *     not inherit the CI job env, so `memory_write` has no target without it.
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *
 * A role adds what only it needs through `extra` (the guardian and janitor add
 * the scheduled commit SHA that `mr_comment` falls back to; the steward adds the
 * search key). Returns undefined when nothing is available, so callers omit
 * `env`.
 */
export function roleCreateEnv(opts: {
  /** The role's own token variable, e.g. `KIT_TOKEN_JANITOR`. */
  tokenVar: string;
  /** Role-specific names to forward verbatim, trimmed, when set. */
  extra?: Record<string, string | undefined>;
  env?: NodeJS.ProcessEnv;
}): Record<string, string> | undefined {
  const env = opts.env ?? process.env;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(opts.extra ?? {})) {
    const trimmed = (value || "").trim();
    if (trimmed) out[name] = trimmed;
  }
  const roleToken = (env[opts.tokenVar] || "").trim();
  if (roleToken) out.GITLAB_TOKEN = roleToken;
  const memoryGroup = (env.KIT_MEMORY_GROUP || env.CI_PROJECT_NAMESPACE || "")
    .trim();
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  if (Object.keys(out).length === 0) return undefined;
  out.GITLAB_HOST = (env.GITLAB_HOST || "gitlab.techtailors.net").trim();
  return out;
}
