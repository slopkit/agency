/**
 * The memory repo on GitHub: `<org>/agency-memory`, a private repo with the
 * same layout as GitLab's `kit-memory`. The App reads and pushes it with its
 * installation token; it cannot create it, so `npm run memory:init` does,
 * with the person's own `gh` sign-in (`src/cli/memory-init.ts`).
 */
import { GitHubRequestError, githubRequest } from "../github/http.ts";
import type { MemoryGitlabConfig, MemoryProject } from "./gitlab-api.ts";

type RepoJson = {
  id: number;
  full_name: string;
  clone_url: string;
  default_branch?: string;
  html_url?: string;
};

/** The command that creates the repo, for errors and logs. */
export function memoryInitCommand(org: string): string {
  return `npm run memory:init -- ${org}`;
}

export function memoryRepoMissing(org: string, repo: string): string {
  return `${org}/${repo} missing: create it with \`${memoryInitCommand(org)}\` in slopkit/agency`;
}

/** The repo, or null when it does not exist or the token cannot see it. */
export async function getGitHubMemoryRepo(
  cfg: Pick<MemoryGitlabConfig, "apiUrl" | "token" | "groupPath" | "projectPath">,
  fetchFn: typeof fetch = fetch,
): Promise<MemoryProject | null> {
  try {
    const data = await githubRequest<RepoJson>(
      { apiUrl: cfg.apiUrl, token: cfg.token, fetchFn },
      { path: `/repos/${cfg.groupPath}/${cfg.projectPath}` },
    );
    return {
      id: data.id,
      pathWithNamespace: data.full_name,
      httpUrlToRepo: data.clone_url,
      defaultBranch: data.default_branch || "main",
      ...(data.html_url ? { webUrl: data.html_url } : {}),
      forge: "github",
    };
  } catch (err) {
    if (err instanceof GitHubRequestError && err.status === 404) return null;
    throw err;
  }
}
