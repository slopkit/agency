/**
 * The forge a session's tools act on, from its environment.
 *
 * `KIT_FORGE=github` selects GitHub: `GITHUB_REPOSITORY` (`owner/repo`) names
 * the repository, `GITHUB_TOKEN` is the role's token and `GITHUB_API_URL` the
 * API base (github.com's when unset). Anything else is GitLab, as before.
 */
import { createGitLabClient } from "../gitlab/client.ts";
import { gitlabEnvConfig } from "../gitlab/env.ts";
import { GITHUB_API_URL } from "../github/http.ts";
import { gitHubForge } from "./github.ts";
import { gitLabForge } from "./gitlab.ts";
import type { Forge, ForgeKind } from "./types.ts";

export function forgeKindFromEnv(env: NodeJS.ProcessEnv = process.env): ForgeKind {
  return env.KIT_FORGE?.trim().toLowerCase() === "github" ? "github" : "gitlab";
}

/** The token the environment's forge calls carry; "" when none is set. */
export function forgeTokenFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return forgeKindFromEnv(env) === "github"
    ? env.GITHUB_TOKEN?.trim() || ""
    : gitlabEnvConfig(env).token;
}

/**
 * The `owner/repo` a GitHub call names. Agency keys a repository by its
 * numeric id, as it keys a GitLab project, because session names carry it;
 * a numeric id resolves to the env's `GITHUB_REPOSITORY`, which the relay
 * sets per repository and a session gets at creation.
 */
export function gitHubRepoOf(
  projectId: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const id = projectId.trim();
  return !id || /^\d+$/.test(id) ? env.GITHUB_REPOSITORY?.trim() || "" : id;
}

/**
 * The forge for `projectId` (a GitLab project id or path, a GitHub
 * `owner/repo`); the environment's own repository when it is empty.
 */
export function forgeFromEnv(
  projectId: string,
  env: NodeJS.ProcessEnv = process.env,
): Forge {
  if (forgeKindFromEnv(env) === "github") {
    const repo = gitHubRepoOf(projectId, env);
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
      throw new Error(`KIT_FORGE=github needs a repository as owner/repo, got ${JSON.stringify(repo)}`);
    }
    return gitHubForge({
      apiUrl: env.GITHUB_API_URL?.trim() || GITHUB_API_URL,
      repo,
      token: env.GITHUB_TOKEN?.trim() || "",
    });
  }
  const { apiUrl, token } = gitlabEnvConfig(env);
  return gitLabForge(createGitLabClient({ apiUrl, projectId, token }));
}
