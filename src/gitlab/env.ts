/**
 * One place for GitLab endpoint and token precedence.
 *
 * Webhook/base URL, tools, memory, and the relay previously resolved these
 * independently and disagreed (token order and `GITLAB_HOST` vs
 * `CI_API_V4_URL`). Keep the rules here so a new instance or credential
 * variable is a one-file change.
 */

/**
 * The instance a session works against when `GITLAB_HOST` is unset: the
 * agency-owned GitLab. The endpoint default and the create-time env builders
 * that must forward a host to a session read the same literal from here.
 */
export const DEFAULT_GITLAB_HOST = "gitlab.techtailors.net";
const DEFAULT_API_URL = `https://${DEFAULT_GITLAB_HOST}/api/v4`;

/**
 * Which instance wins when both endpoint variables are set.
 *
 * - `pipeline` is for a CI helper: `CI_API_V4_URL` names the instance that
 *   dispatched the job, so it wins and `GITLAB_HOST` is the fallback.
 * - `session` is for everything else — relay dispatch, the GitLab tools, the
 *   memory wiki, the operator panels. `GITLAB_HOST` wins because a
 *   `CI_API_V4_URL` inherited from a runtime could name another host, and a
 *   role's PAT must not follow it.
 *
 * Session is the default, so a caller that names no mode keeps today's answer.
 */
export type GitlabEndpointMode = "pipeline" | "session";

export function gitlabApiUrl(
  env: NodeJS.ProcessEnv = process.env,
  mode: GitlabEndpointMode = "session",
): string {
  const host = env.GITLAB_HOST?.trim();
  const fromHost = host ? `https://${host}/api/v4` : "";
  const fromCi = env.CI_API_V4_URL?.trim().replace(/\/$/, "") ?? "";
  const [winner, fallback] = mode === "pipeline"
    ? [fromCi, fromHost]
    : [fromHost, fromCi];
  return winner || fallback || DEFAULT_API_URL;
}

/** Base URL without `/api/v4`: what a clone URL and a console login are built
 * from. `gitlabApiUrlForBase` is its inverse, for the call that needs REST. */
export function gitlabBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
  mode: GitlabEndpointMode = "session",
): string {
  return gitlabApiUrl(env, mode).replace(/\/api\/v4\/?$/, "");
}

/**
 * The REST endpoint behind a base URL this process already resolved — the
 * inverse of `gitlabBaseUrl`, for a caller that holds the base (the relay's
 * clone URL is built from it) and needs `/api/v4` without spelling the segment
 * a second time.
 */
export function gitlabApiUrlForBase(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, "")}/api/v4`;
}

/**
 * `GITLAB_TOKEN` is the per-session credential and wins by default. The
 * memory wiki prefers the group token because every role must read the shared
 * store even when its own PAT is project-scoped.
 */
export function gitlabToken(
  env: NodeJS.ProcessEnv = process.env,
  opts: { preferGroupToken?: boolean } = {},
): string {
  const own = (env.GITLAB_TOKEN || "").trim();
  const group = (env.GITLAB_GROUP_ACCESS_TOKEN || "").trim();
  return opts.preferGroupToken ? group || own : own || group;
}

export function gitlabEnvConfig(
  env: NodeJS.ProcessEnv = process.env,
  opts: { preferGroupToken?: boolean } = {},
): { apiUrl: string; token: string } {
  return { apiUrl: gitlabApiUrl(env), token: gitlabToken(env, opts) };
}
