/**
 * Resolve clone URL + MR branch from the GitLab API.
 */

export type JobCloneTarget = {
  cloneUrl: string;
  branch: string;
};

export type ResolveJobCloneOpts = {
  projectId: string;
  mrIid: number;
  apiUrl: string;
  token: string;
  /** Post-merge split/epic-split need the landing branch, not the MR source. */
  branch?: "source" | "target";
  fetchFn?: typeof fetch;
};

/**
 * GET project `http_url_to_repo` and MR source or target branch.
 * Injectable fetch for unit tests.
 */
export async function resolveJobClone(
  opts: ResolveJobCloneOpts,
): Promise<JobCloneTarget> {
  const fetchFn = opts.fetchFn ?? fetch;
  const headers = {
    "PRIVATE-TOKEN": opts.token,
    Accept: "application/json",
  };
  const projectPath = `${opts.apiUrl}/projects/${
    encodeURIComponent(opts.projectId)
  }`;

  const [projectRes, mrRes] = await Promise.all([
    fetchFn(projectPath, { headers }),
    fetchFn(`${projectPath}/merge_requests/${opts.mrIid}`, { headers }),
  ]);

  if (!projectRes.ok) {
    throw new Error(
      `resolveJobClone project: ${projectRes.status} ${await projectRes.text()}`,
    );
  }
  if (!mrRes.ok) {
    throw new Error(
      `resolveJobClone mr: ${mrRes.status} ${await mrRes.text()}`,
    );
  }

  const project = await projectRes.json() as { http_url_to_repo?: string };
  const mr = await mrRes.json() as {
    source_branch?: string;
    target_branch?: string;
  };
  const cloneUrl = (project.http_url_to_repo || "").trim();
  const prefer = opts.branch ?? "source";
  const rawBranch = prefer === "target" ? mr.target_branch : mr.source_branch;
  const branch = (rawBranch ?? "").trim();
  if (!cloneUrl) throw new Error("resolveJobClone: missing http_url_to_repo");
  if (!branch) {
    throw new Error(
      prefer === "target"
        ? "resolveJobClone: missing target_branch"
        : "resolveJobClone: missing source_branch",
    );
  }
  return { cloneUrl, branch };
}
