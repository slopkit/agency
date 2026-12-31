import {
  GITHUB_MEMORY_REPO,
  memoryGroupFromEnv,
  memoryOnGitHub,
  memoryProjectFromEnv,
} from "./backend.ts";
import { GITHUB_API_URL } from "../github/http.ts";
import { gitlabEnvConfig } from "../gitlab/env.ts";
import { gitlabRequest } from "../gitlab/http.ts";
import { getGitHubMemoryRepo, memoryRepoMissing } from "./github-api.ts";

/**
 * Where the memory repo lives. On GitLab it is `<group>/kit-memory` (or the
 * layer's wiki project); on GitHub `<org>/agency-memory`, which
 * `npm run memory:init` creates (`src/cli/memory-init.ts`).
 */
export type MemoryGitlabConfig = {
  /** `gitlab` when absent. */
  forge?: "gitlab" | "github";
  apiUrl: string;
  token: string;
  groupPath: string;
  projectPath: string;
};

export type MemoryProject = {
  id: number;
  pathWithNamespace: string;
  httpUrlToRepo: string;
  defaultBranch: string;
  /** The project's page, for links to a written file or its commit. */
  webUrl?: string;
  /** `gitlab` when absent; picks the shape of the file and commit links. */
  forge?: "gitlab" | "github";
};

type ProjectJson = {
  id: number;
  path_with_namespace: string;
  http_url_to_repo: string;
  default_branch?: string;
  web_url?: string;
};

export function memoryProjectFullPath(
  cfg: Pick<MemoryGitlabConfig, "groupPath" | "projectPath">,
): string {
  return `${cfg.groupPath}/${cfg.projectPath}`;
}

export { memoryGroupFromEnv };

export function memoryConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MemoryGitlabConfig | null {
  if (memoryOnGitHub(env)) {
    // Only the relay names the org, and only once the repo exists
    // (`src/tenants/memory-repo.ts`): no fallback to the session's own owner.
    const groupPath = env.KIT_MEMORY_GROUP?.trim() ?? "";
    const token = (env.GITHUB_TOKEN || env.GITLAB_TOKEN || "").trim();
    if (!groupPath || !token) return null;
    return {
      forge: "github",
      apiUrl: (env.GITHUB_API_URL?.trim() || GITHUB_API_URL).replace(/\/+$/, ""),
      token,
      groupPath,
      projectPath: env.KIT_MEMORY_PROJECT?.trim() || GITHUB_MEMORY_REPO,
    };
  }
  const groupPath = memoryGroupFromEnv(env);
  if (!groupPath) return null;
  const { apiUrl, token } = gitlabEnvConfig(env, { preferGroupToken: true });
  if (!token) return null;
  return {
    apiUrl,
    token,
    groupPath,
    projectPath: memoryProjectFromEnv(env),
  };
}

function mapProject(data: ProjectJson): MemoryProject {
  return {
    id: data.id,
    pathWithNamespace: data.path_with_namespace,
    httpUrlToRepo: data.http_url_to_repo,
    defaultBranch: data.default_branch || "main",
    ...(data.web_url ? { webUrl: data.web_url } : {}),
  };
}

/** The username git sends with the config's token: GitHub wants `x-access-token`. */
export function memoryGitUser(cfg: Pick<MemoryGitlabConfig, "forge">): string | undefined {
  return cfg.forge === "github" ? "x-access-token" : undefined;
}

/** A link to `path` at `sha` and to the commit, on the repo's forge. */
export function memoryFileLinks(
  project: MemoryProject,
  sha: string,
  path: string,
): { fileUrl: string; commitUrl: string } | null {
  const web = project.webUrl?.replace(/\/+$/, "");
  if (!web) return null;
  const sep = project.forge === "github" ? "" : "/-";
  return {
    fileUrl: `${web}${sep}/blob/${sha}/${path}`,
    commitUrl: `${web}${sep}/commit/${sha}`,
  };
}

export async function getMemoryProject(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch = fetch,
): Promise<MemoryProject | null> {
  if (cfg.forge === "github") return getGitHubMemoryRepo(cfg, fetchFn);
  const full = memoryProjectFullPath(cfg);
  const data = await gitlabRequest<ProjectJson>({
    apiUrl: cfg.apiUrl,
    token: cfg.token,
    path: `/projects/${encodeURIComponent(full)}`,
    allowStatus: [404],
    error: `get memory project ${full}`,
    fetchFn,
  });
  return data ? mapProject(data) : null;
}

async function resolveNamespaceId(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch,
): Promise<number> {
  const list = await gitlabRequest<Array<
    { id: number; path: string; full_path?: string }
  >>({
    apiUrl: cfg.apiUrl,
    token: cfg.token,
    path: `/namespaces?search=${encodeURIComponent(cfg.groupPath)}`,
    error: `resolve namespace ${cfg.groupPath}`,
    fetchFn,
  }) ?? [];
  // The search is by substring, so it also finds other people's groups.
  const match = list.find((n) => (n.full_path ?? n.path) === cfg.groupPath);
  if (!match) {
    throw new Error(`Namespace ${cfg.groupPath} not found`);
  }
  return match.id;
}

export async function createMemoryProject(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch = fetch,
): Promise<MemoryProject> {
  const namespaceId = await resolveNamespaceId(cfg, fetchFn);
  const data = await gitlabRequest<ProjectJson>({
    apiUrl: cfg.apiUrl,
    token: cfg.token,
    path: `/projects`,
    method: "POST",
    body: {
      name: cfg.projectPath,
      path: cfg.projectPath,
      namespace_id: namespaceId,
      visibility: "private",
      initialize_with_readme: true,
      default_branch: "main",
    },
    error: "create memory project",
    fetchFn,
  });
  return mapProject(data!);
}

export async function ensureMemoryProject(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch = fetch,
): Promise<MemoryProject> {
  const existing = await getMemoryProject(cfg, fetchFn);
  if (existing) return existing;
  // The App has no Administration permission, so it cannot create a repo.
  if (cfg.forge === "github") throw new Error(memoryRepoMissing(cfg.groupPath, cfg.projectPath));
  return createMemoryProject(cfg, fetchFn);
}
