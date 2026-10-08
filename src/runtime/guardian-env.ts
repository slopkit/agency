/**
 * Create-time env for a daily guardian session.
 *
 * The scheduled CI job holds the guardian's per-role PAT and the memory group,
 * so it forwards them on session create instead of relying on the shared Rig
 * runtime env (which maps `KIT_TOKEN_<ROLE>` only when the var is present
 * there, which it is not for the guardian):
 *   - `KIT_TOKEN_GUARDIAN` → `GITLAB_TOKEN` — lets the session open its
 *     `kit::spec` MR. Without it every guardian tool that needs GitLab
 *     (mr_open_draft, mr_merge) fails with "No GitLab token".
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, derived from
 *     `KIT_MEMORY_GROUP` or the CI job's `CI_PROJECT_NAMESPACE`. Rig sessions do
 *     not inherit the CI job env, so `memory_write` (the daily `daily/<date>.md`
 *     note) has no target without it.
 *
 * Returns undefined when nothing is available, so callers omit `env`.
 */
export function guardianCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const roleToken = (env.KIT_TOKEN_GUARDIAN || "").trim();
  if (roleToken) out.GITLAB_TOKEN = roleToken;
  const memoryGroup = (env.KIT_MEMORY_GROUP || env.CI_PROJECT_NAMESPACE || "")
    .trim();
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  return Object.keys(out).length > 0 ? out : undefined;
}
