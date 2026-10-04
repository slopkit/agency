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
  return Object.keys(out).length > 0 ? out : undefined;
}
