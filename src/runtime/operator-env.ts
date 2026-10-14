/**
 * Create-time env for an operator session.
 *
 * The caller (the deployed relay on a mention, or the `operator-start` CLI)
 * holds the operator's per-role PAT, the memory group, and the transcripts DSN,
 * so it forwards them on session create instead of relying on the shared Rig
 * runtime env:
 *   - `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN` — the operator PAT (the runtime maps
 *     `KIT_TOKEN_<ROLE>` only when the var is present in the runtime env, which
 *     it is not for the operator). Without it every GitLab tool the operator
 *     uses (`glab`, `mr_open_draft`, `mr_merge`) fails.
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, derived from
 *     `KIT_MEMORY_GROUP` or the CI job's `CI_PROJECT_NAMESPACE`. Rig sessions do
 *     not inherit the CI job env, so `memory_*` has no target without it.
 *   - `FLUE_DATABASE_URL` — the transcripts DSN, so the operator reads session
 *     transcripts in-cluster instead of through a kubectl tunnel. The
 *     operator-kit layer deliberately does not declare it (it composes no `flue`
 *     layer), so it only ever travels in this `env` payload.
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *
 * Returns undefined when nothing is available, so callers omit `env`.
 */
export function operatorCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const roleToken = (env.KIT_TOKEN_OPERATOR || "").trim();
  if (roleToken) out.GITLAB_TOKEN = roleToken;
  const memoryGroup = (env.KIT_MEMORY_GROUP || env.CI_PROJECT_NAMESPACE || "")
    .trim();
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  const dsn = (env.FLUE_DATABASE_URL || "").trim();
  if (dsn) out.FLUE_DATABASE_URL = dsn;
  if (Object.keys(out).length === 0) return undefined;
  out.GITLAB_HOST = (env.GITLAB_HOST || "gitlab.techtailors.net").trim();
  return out;
}

/**
 * The operator's scratch checkout is `slopkit/chat-stack` — one conversation
 * workspace it can clone other projects into, never the agency repo and never a
 * single target project.
 *
 * The clone URL has exactly one home (this constant). Entry points resolve the
 * override themselves at the CLI/webhook boundary, in the house style of
 * `KIT_GUARDIAN_REPO_URL` (see `src/cli/guardian-daily.ts`) and
 * `KIT_AGENCY_REPO_URL` (see `src/cli/steward-daily.ts`):
 * `KIT_OPERATOR_REPO_URL || OPERATOR_REPO_URL_DEFAULT`.
 */
export const OPERATOR_REPO_URL_DEFAULT =
  "https://gitlab.techtailors.net/slopkit/chat-stack.git";

/** Same shape, in session-name form (`agency-operator:latest`). */
export const OPERATOR_AGENT = "repo.slopkit.dev/agency-operator:latest";
