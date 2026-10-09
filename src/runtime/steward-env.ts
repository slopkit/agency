/**
 * Create-time env for the steward session.
 *
 * The caller (the scheduled CI job, or the deployed relay) holds the steward's
 * layer secret and per-role PAT, so it forwards them on session create instead
 * of relying on the shared Rig runtime env:
 *   - `BRAVE_API_KEY` — the brave-search layer secret.
 *   - `KIT_TOKEN_STEWARD` → `GITLAB_TOKEN` — the steward PAT (the runtime maps
 *     `KIT_TOKEN_<ROLE>` only when it is present in the runtime env, which it is
 *     not for the steward).
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, derived from
 *     `KIT_MEMORY_GROUP` or the CI job's `CI_PROJECT_NAMESPACE`. Rig sessions do
 *     not inherit the CI job env, so `memory_write` has no target without it.
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *
 * Returns undefined when nothing is available, so callers omit `env`.
 */
export function stewardCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const brave = (env.BRAVE_API_KEY || "").trim();
  if (brave) out.BRAVE_API_KEY = brave;
  const roleToken = (env.KIT_TOKEN_STEWARD || "").trim();
  if (roleToken) out.GITLAB_TOKEN = roleToken;
  const memoryGroup = (env.KIT_MEMORY_GROUP || env.CI_PROJECT_NAMESPACE || "")
    .trim();
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  if (Object.keys(out).length === 0) return undefined;
  out.GITLAB_HOST = (env.GITLAB_HOST || "gitlab.techtailors.net").trim();
  return out;
}
