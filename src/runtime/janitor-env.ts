/**
 * Create-time env for a janitor survey session.
 *
 * The manual job and the daily schedule hold the janitor's per-role PAT and the
 * memory group, so they forward them on session create instead of relying on
 * the shared Rig runtime env (which maps `KIT_TOKEN_<ROLE>` only when the var is
 * present there, which it is not for the janitor):
 *   - `KIT_TOKEN_JANITOR` → `GITLAB_TOKEN` — lets the session open its
 *     `kit::refactor` and `kit::spec` MRs. Without it every janitor tool that
 *     needs GitLab fails with "No GitLab token".
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, derived from
 *     `KIT_MEMORY_GROUP` or the CI job's `CI_PROJECT_NAMESPACE`. Rig sessions do
 *     not inherit the CI job env, so `memory_write` (the daily note) has no
 *     target without it.
 *   - `KIT_COMMIT_SHA` — the pipeline's commit (the project's default-branch
 *     tip). A survey has no MR, so `mr_comment` needs a commit to fall back to.
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *
 * Returns undefined when nothing is available, so callers omit `env`.
 */
export function janitorCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const roleToken = (env.KIT_TOKEN_JANITOR || "").trim();
  if (roleToken) out.GITLAB_TOKEN = roleToken;
  const memoryGroup = (env.KIT_MEMORY_GROUP || env.CI_PROJECT_NAMESPACE || "")
    .trim();
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  const commitSha = (env.KIT_COMMIT_SHA || env.CI_COMMIT_SHA || "").trim();
  if (commitSha) out.KIT_COMMIT_SHA = commitSha;
  if (Object.keys(out).length === 0) return undefined;
  out.GITLAB_HOST = (env.GITLAB_HOST || "gitlab.techtailors.net").trim();
  return out;
}
