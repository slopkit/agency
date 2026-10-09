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
  const token = env.GITLAB_GROUP_ACCESS_TOKEN || env.GITLAB_TOKEN || "";
  const groupPath = memoryGroupFromEnv(env);
  if (!token || !groupPath) return null;
  const host = env.GITLAB_HOST?.trim();
  const apiUrl = host
    ? `https://${host}/api/v4`
    : (env.CI_API_V4_URL || "https://gitlab.techtailors.net/api/v4");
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

function headers(token: string, json = false): Record<string, string> {
  const h: Record<string, string> = { "PRIVATE-TOKEN": token };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

export async function getMemoryProject(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch = fetch,
): Promise<MemoryProject | null> {
  const full = memoryProjectFullPath(cfg);
  const url = `${cfg.apiUrl}/projects/${encodeURIComponent(full)}`;
  const res = await fetchFn(url, { headers: headers(cfg.token) });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`get memory project ${full}: ${res.status} ${await res.text()}`);
  }
  return mapProject(await res.json() as ProjectJson);
}

async function resolveNamespaceId(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch,
): Promise<number> {
  const url =
    `${cfg.apiUrl}/namespaces?search=${encodeURIComponent(cfg.groupPath)}`;
  const res = await fetchFn(url, { headers: headers(cfg.token) });
  if (!res.ok) {
    throw new Error(
      `resolve namespace ${cfg.groupPath}: ${res.status} ${await res.text()}`,
    );
  }
  const list = await res.json() as Array<
    { id: number; path: string; full_path?: string }
  >;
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
  const res = await fetchFn(`${cfg.apiUrl}/projects`, {
    method: "POST",
    headers: headers(cfg.token, true),
    body: JSON.stringify({
      name: cfg.projectPath,
      path: cfg.projectPath,
      namespace_id: namespaceId,
      visibility: "private",
      initialize_with_readme: true,
      default_branch: "main",
    }),
  });
  if (!res.ok) {
    throw new Error(
      `create memory project: ${res.status} ${await res.text()}`,
    );
  }
  return mapProject(await res.json() as ProjectJson);
}

export async function ensureMemoryProject(
  cfg: MemoryGitlabConfig,
  fetchFn: typeof fetch = fetch,
): Promise<MemoryProject> {
  const existing = await getMemoryProject(cfg, fetchFn);
  if (existing) return existing;
  return createMemoryProject(cfg, fetchFn);
}
