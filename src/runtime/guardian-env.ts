/**
 * Create-time env for a daily guardian session.
 *
 * The scheduled CI job holds the guardian's per-role PAT, so it forwards it on
 * session create instead of relying on the shared Rig runtime env (which maps
 * `KIT_TOKEN_<ROLE>` only when the var is present there, which it is not for
 * the guardian):
 *   - `KIT_TOKEN_GUARDIAN` → `GITLAB_TOKEN` — lets the session open its
 *     `kit::spec` MR and write the daily memory note. Without it every
 *     guardian tool that needs GitLab (mr_open_draft, mr_merge, memory_write)
 *     fails with "No GitLab token".
 *
 * Returns undefined when nothing is available, so callers omit `env`.
 */
export function guardianCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const roleToken = (env.KIT_TOKEN_GUARDIAN || "").trim();
  if (roleToken) out.GITLAB_TOKEN = roleToken;
  return Object.keys(out).length > 0 ? out : undefined;
}
