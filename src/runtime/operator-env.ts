/**
 * Create-time env for an operator conversation session.
 *
 * The caller (the operator entry point, or a hand-started session) holds the
 * operator's per-role PAT, the memory group, and the transcripts DSN, so it
 * forwards them on session create instead of relying on the shared Rig runtime
 * env (which maps `KIT_TOKEN_<ROLE>` only when the var is present there, which
 * it is not for the operator):
 *   - `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN` — the operator PAT. Without it
 *     every tool that needs GitLab fails with "No GitLab token".
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, derived from
 *     `KIT_MEMORY_GROUP` or the CI job's `CI_PROJECT_NAMESPACE`. Rig sessions do
 *     not inherit the CI job env, so `memory_*` tools have no wiki target
 *     without it.
 *   - `FLUE_DATABASE_URL` — the transcripts DSN, so transcripts work without a
 *     kubectl tunnel. It must not be declared in the operator-kit layer
 *     (`flake.nix` asserts the operator-kit secretspec has no
 *     `FLUE_DATABASE_URL`: the operator composes no flue layer); it travels
 *     only in this create `env` payload.
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *   - `RIG_RUNTIME_URL` / `RIG_RUNTIME_TOKEN` — the Rig supervisor base URL and
 *     bearer token, forwarded as a pair. `RuntimeClient.fromEnv` reads exactly
 *     these two names and throws without both; `session_stop` builds its client
 *     through that factory. Forwarding the token gives the operator session the
 *     supervisor's full authority (list/create/prompt/delete any session),
 *     which is the surface stop needs and is intended per the SPEC ("authority
 *     is the token, not a state-machine edge"). A scoped token would be tighter;
 *     out of scope here.
 *
 * Returns undefined when nothing is available, so callers omit `env`.
 */

/**
 * Default clone URL for the operator's conversation workdir.
 *
 * The session workdir is a scratch clone of `slopkit/chat-stack` (not
 * `slopkit/agency`, not a single target project): the operator works out of
 * chat-stack and clones another project lazily when it decides to work there.
 * The entry point reads `KIT_OPERATOR_REPO_URL || OPERATOR_REPO_URL_DEFAULT`,
 * matching the per-role env-knob convention (`KIT_GUARDIAN_REPO_URL`,
 * `KIT_AGENCY_REPO_URL`). This constant is the single home for the literal.
 */
export const OPERATOR_REPO_URL_DEFAULT =
  "https://gitlab.techtailors.net/slopkit/chat-stack.git";

/** Operator agent image; the image name is shared by the relay and the CLI. */
export const OPERATOR_AGENT = "repo.slopkit.dev/agency-operator:latest";

export function operatorCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
  opts: { ownerSession?: string } = {},
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const roleToken = (env.KIT_TOKEN_OPERATOR || "").trim();
  if (roleToken) out.GITLAB_TOKEN = roleToken;
  const memoryGroup = (env.KIT_MEMORY_GROUP || env.CI_PROJECT_NAMESPACE || "")
    .trim();
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  const dsn = (env.FLUE_DATABASE_URL || "").trim();
  if (dsn) out.FLUE_DATABASE_URL = dsn;
  // Both or neither: `RuntimeClient.fromEnv` throws unless both are set, so
  // forwarding one alone would create a session whose `session_stop` still
  // can't reach the runtime. Omitting the pair keeps the "not configured" path.
  const runtimeUrl = (env.RIG_RUNTIME_URL || "").trim();
  const runtimeToken = (env.RIG_RUNTIME_TOKEN || "").trim();
  if (runtimeUrl && runtimeToken) {
    out.RIG_RUNTIME_URL = runtimeUrl;
    out.RIG_RUNTIME_TOKEN = runtimeToken;
  }
  // The subscription tools read `ownerSession` from `KIT_SESSION_NAME` so a tool
  // call can never name another session. Forwarded only when the caller (M2's
  // entry point) supplies it; on its own it is not enough to be useful.
  const ownerSession = (opts.ownerSession || "").trim();
  if (ownerSession) out.KIT_SESSION_NAME = ownerSession;
  // The session name alone is not enough to be useful, so it does not count
  // toward "there is something to forward".
  const substantive = Object.keys(out).filter((k) => k !== "KIT_SESSION_NAME");
  if (substantive.length === 0) return undefined;
  out.GITLAB_HOST = (env.GITLAB_HOST || "gitlab.techtailors.net").trim();
  return out;
}
