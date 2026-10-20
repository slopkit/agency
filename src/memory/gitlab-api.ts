import { gitlabEnvConfig } from "../gitlab/env.ts";
import { gitlabRequest } from "../gitlab/http.ts";

export type MemoryGitlabConfig = {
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
};

type ProjectJson = {
  id: number;
  path_with_namespace: string;
  http_url_to_repo: string;
  default_branch?: string;
};

export function memoryProjectFullPath(
  cfg: Pick<MemoryGitlabConfig, "groupPath" | "projectPath">,
): string {
  return `${cfg.groupPath}/${cfg.projectPath}`;
}

/** Group that owns kit-memory. CI jobs set CI_PROJECT_NAMESPACE; Rig sessions have CI_PROJECT_PATH. */
export function memoryGroupFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env.KIT_MEMORY_GROUP?.trim() || env.CI_PROJECT_NAMESPACE?.trim();
  if (explicit) return explicit;
  const path = env.CI_PROJECT_PATH?.trim() ?? "";
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

export function memoryConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MemoryGitlabConfig | null {
  const groupPath = memoryGroupFromEnv(env);
  if (!groupPath) return null;
  const { apiUrl, token } = gitlabEnvConfig(env, { preferGroupToken: true });
  if (!token) return null;
  return {
    apiUrl,
    token,
    groupPath,
    projectPath: env.KIT_MEMORY_PROJECT || "kit-memory",
  };
}

function mapProject(data: ProjectJson): MemoryProject {
  return {
    id: data.id,
    pathWithNamespace: data.path_with_namespace,
    httpUrlToRepo: data.http_url_to_repo,
    defaultBranch: data.default_branch || "main",
  };
}

export async function getMemoryProject(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch = fetch,
): Promise<MemoryProject | null> {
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
  const match = list.find((n) =>
    n.full_path === cfg.groupPath || n.path === cfg.groupPath
  ) ?? list[0];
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
  return createMemoryProject(cfg, fetchFn);
}
