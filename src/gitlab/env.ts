/**
 * One place for GitLab endpoint and token precedence.
 *
 * Webhook/base URL, tools, memory, and the relay previously resolved these
 * independently and disagreed (token order and `GITLAB_HOST` vs
 * `CI_API_V4_URL`). Keep the rules here so a new instance or credential
 * variable is a one-file change.
 */
const DEFAULT_API_URL = "https://gitlab.techtailors.net/api/v4";

export function gitlabApiUrl(env: NodeJS.ProcessEnv = process.env): string {
  const host = env.GITLAB_HOST?.trim();
  if (host) return `https://${host}/api/v4`;
  const fromCi = env.CI_API_V4_URL?.trim();
  if (fromCi) return fromCi.replace(/\/$/, "");
  return DEFAULT_API_URL;
}

/** Base URL without `/api/v4`, for pipeline/note endpoints that append it. */
export function gitlabBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return gitlabApiUrl(env).replace(/\/api\/v4\/?$/, "");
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
